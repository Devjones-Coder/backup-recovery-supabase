import { z } from "zod";

import type { AppConfig, NotificationEvent } from "../types/app";
import type { BackupStorageService } from "../services/backup-storage-service";
import type { HealthService } from "../services/health-service";
import type { LoggerService } from "../services/logger-service";
import type { NotificationService } from "../services/notification-service";
import type { RuntimeSettingsService } from "../services/runtime-settings-service";
import type { StateService } from "../services/state-service";
import type { BackupScheduler } from "../scheduler/backup-scheduler";
import { maskSensitiveText } from "../utils/security";

const logQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  level: z.enum(["info", "warning", "error"]).optional(),
  category: z.string().min(1).optional()
});

const notificationsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  event: z.enum(["backup_cycle_failed", "backup_cycle_succeeded", "webhook_test"]).optional(),
  delivered: z
    .enum(["true", "false"])
    .optional()
    .transform((value) => (value === undefined ? undefined : value === "true")),
  cycleId: z.string().uuid().optional()
});

export class MonitoringController {
  public constructor(
    private readonly config: AppConfig,
    private readonly stateService: StateService,
    private readonly backupStorage: BackupStorageService,
    private readonly healthService: HealthService,
    private readonly notificationService: NotificationService,
    private readonly logger: LoggerService,
    private readonly settingsService: RuntimeSettingsService,
    private readonly scheduler: BackupScheduler,
    private readonly startedAt: number
  ) {}

  public getHealth() {
    return {
      status: "ok",
      uptimeSeconds: Math.floor((Date.now() - this.startedAt) / 1000),
      scheduler: {
        paused: this.stateService.getState().backupsPaused,
        nextCycleAt: this.scheduler.getNextCycleAt()
      },
      localDatabase: {
        status: "healthy"
      },
      version: this.config.version
    };
  }

  public getSourceHealth() {
    return this.healthService.getStatus("source");
  }

  public getTargetHealth() {
    return this.healthService.getStatus("target");
  }

  public getStatus() {
    const state = this.stateService.getState();
    const lastWebhookDelivery = this.notificationService.getLastDelivery();
    const settings = this.settingsService.getSettings();
    const durations = this.backupStorage.getAverageDurations(20);
    return {
      mode: state.backupsPaused ? "paused" : "active",
      cycleId: state.cycleId,
      cycleRunning: state.cycleRunning,
      currentStage: state.currentStage,
      currentAttempt: state.currentAttempt,
      lastCycleAt: state.lastCycleAt,
      nextCycleAt: state.nextCycleAt,
      lastCycleResult: state.lastCycleResult,
      lastDumpFilename: state.lastDumpFilename,
      lastDumpSizeBytes: state.lastDumpSizeBytes,
      lastDumpChecksum: state.lastDumpChecksum,
      lastSuccessfulBackupAt: state.lastSuccessfulBackupAt,
      lastSuccessfulRestoreAt: state.lastSuccessfulRestoreAt,
      lastDumpDurationMs: state.lastDumpDurationMs,
      lastRestoreDurationMs: state.lastRestoreDurationMs,
      averageDumpDurationMs: durations.dumpDurationMs,
      averageRestoreDurationMs: durations.restoreDurationMs,
      lastError: state.lastError,
      currentBackups: this.backupStorage.countBackups(),
      settings: {
        ...settings,
        sourceDatabaseUrl: maskSensitiveText(settings.sourceDatabaseUrl),
        targetDatabaseUrl: maskSensitiveText(settings.targetDatabaseUrl)
      },
      webhookConfigured: this.notificationService.isConfigured(),
      lastWebhookDelivery: lastWebhookDelivery
        ? {
            event: lastWebhookDelivery.event,
            delivered: lastWebhookDelivery.delivered,
            timestamp: lastWebhookDelivery.timestamp
          }
        : null,
      sourceDatabase: this.healthService.getStatus("source"),
      targetDatabase: this.healthService.getStatus("target")
    };
  }

  public getBackups() {
    return this.backupStorage.listBackups(this.settingsService.getSettings().maxBackups).map((backup) => ({
      name: backup.filename,
      sizeBytes: backup.sizeBytes,
      createdAt: backup.createdAt,
      checksum: backup.checksum,
      status: backup.status
    }));
  }

  public getNotifications(query: unknown) {
    const parsed = notificationsQuerySchema.parse(query);
    return this.notificationService.listNotifications({
      limit: parsed.limit,
      event: parsed.event as NotificationEvent | undefined,
      delivered: parsed.delivered,
      cycleId: parsed.cycleId
    });
  }

  public getLogs(query: unknown) {
    const parsed = logQuerySchema.parse(query);
    return this.logger.list(parsed);
  }

  public getErrors() {
    return this.logger.list({ level: "error", limit: 100 });
  }
}
