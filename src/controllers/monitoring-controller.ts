import { z } from "zod";

import type { AppConfig } from "../types/app";
import type { HealthService } from "../services/health-service";
import type { LoggerService } from "../services/logger-service";
import type { StateService } from "../services/state-service";
import type { BackupScheduler } from "../scheduler/backup-scheduler";

const logQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  level: z.enum(["info", "warning", "error"]).optional(),
  category: z.string().min(1).optional()
});

export class MonitoringController {
  public constructor(
    private readonly config: AppConfig,
    private readonly stateService: StateService,
    private readonly healthService: HealthService,
    private readonly logger: LoggerService,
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
    return {
      mode: state.backupsPaused ? "paused" : "active",
      cycleRunning: state.cycleRunning,
      lastCycleAt: state.lastCycleAt,
      nextCycleAt: state.nextCycleAt,
      lastCycleResult: state.lastCycleResult,
      lastError: state.lastError,
      currentBackups: 0,
      sourceDatabase: this.healthService.getStatus("source"),
      targetDatabase: this.healthService.getStatus("target")
    };
  }

  public getLogs(query: unknown) {
    const parsed = logQuerySchema.parse(query);
    return this.logger.list(parsed);
  }

  public getErrors() {
    return this.logger.list({ level: "error", limit: 100 });
  }
}
