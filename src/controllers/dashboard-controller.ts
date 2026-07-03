import type { BackupStorageService } from "../services/backup-storage-service";
import type { LoggerService } from "../services/logger-service";
import type { RuntimeSettingsService } from "../services/runtime-settings-service";
import type { BackupController } from "./backup-controller";
import type { MonitoringController } from "./monitoring-controller";
import type { BackupScheduler } from "../scheduler/backup-scheduler";

export class DashboardController {
  public constructor(
    private readonly settingsService: RuntimeSettingsService,
    private readonly backupStorage: BackupStorageService,
    private readonly scheduler: BackupScheduler,
    private readonly monitoringController: MonitoringController,
    private readonly backupController: BackupController,
    private readonly logger: LoggerService
  ) {}

  public getSummary() {
    const status = this.monitoringController.getStatus();
    const settings = this.settingsService.getSettings();
    const recentBackups = this.monitoringController.getBackups().slice(0, 12).map((backup) => ({
      ...backup,
      manifest: this.backupStorage.readManifest(backup.name)
    }));
    const recentLogs = this.monitoringController
      .getLogs({ limit: 60 })
      .filter((log) => ["backup", "dump_validation", "target_validation", "scheduler", "retention"].includes(log.category))
      .slice(0, 30);

    return {
      status,
      settings,
      recentBackups,
      recentLogs
    };
  }

  public getSettings() {
    return this.settingsService.getSettings();
  }

  public updateSettings(input: unknown) {
    const previous = this.settingsService.getSettings();
    const settings = this.settingsService.updateSettings(input);

    if (settings.maxBackups !== previous.maxBackups) {
      this.backupStorage.applyRetention();
    }

    const nextCycleAt = this.scheduler.refreshSchedule();

    this.logger.info({
      category: "settings",
      message: "Dashboard settings updated",
      stage: "dashboard_settings",
      details: {
        previous,
        next: settings,
        nextCycleAt
      },
      source: "dashboard"
    });

    return {
      settings,
      nextCycleAt
    };
  }

  public getLogs(query: unknown) {
    return this.monitoringController.getLogs(query);
  }

  public getBackups() {
    return this.monitoringController.getBackups().map((backup) => ({
      ...backup,
      manifest: this.backupStorage.readManifest(backup.name)
    }));
  }

  public async runManualBackup() {
    return this.backupController.runManualCycle();
  }

  public pauseBackups() {
    return this.backupController.pause();
  }

  public resumeBackups() {
    return this.backupController.resume();
  }
}
