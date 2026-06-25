import type { LoggerService } from "./logger-service";
import type { StateService } from "./state-service";

import { nowIso } from "../utils/time";

export class BackupConflictError extends Error {}
export class BackupPausedError extends Error {}

export class BackupCycleService {
  public constructor(
    private readonly stateService: StateService,
    private readonly logger: LoggerService
  ) {}

  public async runBackupCycle(trigger: "manual" | "scheduled" | "startup"): Promise<void> {
    const current = this.stateService.getState();

    if (current.backupsPaused) {
      throw new BackupPausedError("Backup cycles are paused");
    }

    if (current.cycleRunning) {
      throw new BackupConflictError("A backup cycle is already running");
    }

    const startedAt = nowIso();
    const startedMs = Date.now();
    this.stateService.update({
      cycleRunning: true,
      activeCycleStartedAt: startedAt,
      activeCycleTrigger: trigger,
      lastError: undefined
    });

    this.logger.info({
      category: "backup",
      message: "Backup cycle started",
      stage: "runBackupCycle",
      details: { trigger },
      source: "backup-cycle"
    });

    try {
      await Promise.resolve();

      const durationMs = Date.now() - startedMs;
      this.stateService.update({
        cycleRunning: false,
        activeCycleStartedAt: undefined,
        activeCycleTrigger: undefined,
        lastCycleAt: startedAt,
        lastCycleResult: "success"
      });

      this.logger.info({
        category: "backup",
        message: "Backup cycle finished",
        stage: "runBackupCycle",
        details: { trigger, result: "success" },
        durationMs,
        source: "backup-cycle"
      });
    } catch (error) {
      const durationMs = Date.now() - startedMs;
      const message = error instanceof Error ? error.message : "Unknown cycle error";
      this.stateService.update({
        cycleRunning: false,
        activeCycleStartedAt: undefined,
        activeCycleTrigger: undefined,
        lastCycleAt: startedAt,
        lastCycleResult: "failed",
        lastError: message
      });

      this.logger.error({
        category: "backup",
        message: `Backup cycle failed: ${message}`,
        stage: "runBackupCycle",
        details: { trigger },
        durationMs,
        source: "backup-cycle"
      });

      throw error;
    }
  }

  public recoverInterruptedCycle(): void {
    const state = this.stateService.getState();

    if (!state.cycleRunning) {
      return;
    }

    this.stateService.update({
      cycleRunning: false,
      lastCycleAt: state.activeCycleStartedAt,
      lastCycleResult: "interrupted",
      lastError: "Application stopped during a running cycle",
      activeCycleStartedAt: undefined,
      activeCycleTrigger: undefined
    });

    this.logger.warning({
      category: "backup",
      message: "Interrupted cycle recovered during startup",
      stage: "startupRecovery",
      details: { previousTrigger: state.activeCycleTrigger },
      source: "backup-cycle"
    });
  }
}
