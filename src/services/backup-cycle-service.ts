import type { AppConfig } from "../types/app";
import { nowIso, secondsToMs } from "../utils/time";
import type { HealthService } from "./health-service";
import type { LoggerService } from "./logger-service";
import type { BackupStorageService } from "./backup-storage-service";
import type { PostgresBackupService } from "./postgres-backup-service";
import type { StateService } from "./state-service";

export class BackupConflictError extends Error {}
export class BackupPausedError extends Error {}

type WaitFunction = (ms: number) => Promise<void>;

export class BackupCycleService {
  public constructor(
    private readonly config: AppConfig,
    private readonly stateService: StateService,
    private readonly logger: LoggerService,
    private readonly healthService: HealthService,
    private readonly backupStorage: BackupStorageService,
    private readonly postgresBackup: PostgresBackupService,
    private readonly wait: WaitFunction = async (ms) =>
      new Promise((resolve) => setTimeout(resolve, ms))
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
      currentStage: "starting",
      currentAttempt: 0,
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
      const sourceHealth = await this.healthService.runCheck("source");
      const targetHealth = await this.healthService.runCheck("target");
      await this.postgresBackup.verifyHealthStatuses(sourceHealth, targetHealth);

      let attempt = 0;
      let lastError = "Unknown cycle error";

      while (attempt < this.config.maxAttemptsPerCycle) {
        attempt += 1;
        this.stateService.update({
          currentStage: "dumping",
          currentAttempt: attempt
        });

        this.logger.info({
          category: "backup",
          message: `Dump attempt ${attempt} started`,
          stage: "dump",
          details: { trigger, attempt },
          source: "backup-cycle"
        });

        let filename: string | undefined;
        let filePath: string | undefined;

        try {
          ({ filename, filePath } = this.backupStorage.createDumpFilePath());
          const dump = await this.postgresBackup.createDump(filePath);

          this.logger.info({
            category: "backup",
            message: "Dump completed",
            stage: "dump",
            details: { attempt, filename: dump.filename },
            durationMs: dump.durationMs,
            source: "backup-cycle"
          });

          this.stateService.update({
            currentStage: "validating_dump",
            lastDumpFilename: filename,
            lastDumpDurationMs: dump.durationMs
          });

          this.logger.info({
            category: "backup",
            message: "Dump validation started",
            stage: "validateDump",
            details: { attempt, filename },
            source: "backup-cycle"
          });

          await this.postgresBackup.validateDump(filePath, ["public", "auth"]);
          const checksum = this.backupStorage.computeChecksum(filePath);
          const sizeBytes = this.backupStorage.getFileSize(filePath);
          const validatedAt = nowIso();

          this.backupStorage.registerManagedBackup({
            filename,
            sizeBytes,
            checksum,
            status: "validated",
            validatedAt
          });

          this.logger.info({
            category: "backup",
            message: "Dump validation completed",
            stage: "validateDump",
            details: { attempt, filename, checksum, sizeBytes },
            source: "backup-cycle"
          });

          this.stateService.update({
            currentStage: "restoring",
            lastDumpFilename: filename,
            lastDumpSizeBytes: sizeBytes,
            lastDumpChecksum: checksum,
            lastValidatedDumpAt: validatedAt,
            lastSuccessfulBackupAt: validatedAt
          });

          this.logger.info({
            category: "backup",
            message: "Restore started",
            stage: "restore",
            details: { attempt, filename },
            source: "backup-cycle"
          });

          const restore = await this.postgresBackup.restoreDump(filePath);
          const restoredAt = nowIso();

          this.logger.info({
            category: "backup",
            message: "Restore completed",
            stage: "restore",
            details: { attempt, filename },
            durationMs: restore.durationMs,
            source: "backup-cycle"
          });

          this.stateService.update({
            currentStage: "validating_target",
            lastRestoreDurationMs: restore.durationMs
          });

          this.logger.info({
            category: "backup",
            message: "Target validation started",
            stage: "validateTarget",
            details: { attempt, filename },
            source: "backup-cycle"
          });

          await this.postgresBackup.validateTarget();

          this.backupStorage.markStatus(filename, "restored", restoredAt);

          this.logger.info({
            category: "backup",
            message: "Target validation completed",
            stage: "validateTarget",
            details: { attempt, filename },
            source: "backup-cycle"
          });

          this.stateService.update({
            currentStage: "retention",
            lastSuccessfulRestoreAt: restoredAt
          });

          this.logger.info({
            category: "retention",
            message: "Retention started",
            stage: "retention",
            details: { filename },
            source: "backup-cycle"
          });

          const kept = this.backupStorage.applyRetention(filename);
          const durationMs = Date.now() - startedMs;
          this.stateService.update({
            cycleRunning: false,
            currentStage: "completed",
            currentAttempt: attempt,
            activeCycleStartedAt: undefined,
            activeCycleTrigger: undefined,
            lastCycleAt: startedAt,
            lastCycleResult: "success",
            backupCount: kept.length,
            nextCycleAt: this.stateService.getState().nextCycleAt
          });

          this.logger.info({
            category: "backup",
            message: "Backup cycle finished",
            stage: "runBackupCycle",
            details: { trigger, result: "success", attempt, filename },
            durationMs,
            source: "backup-cycle"
          });

          return;
        } catch (error) {
          lastError = error instanceof Error ? error.message : "Unknown cycle error";

          if (filePath && this.backupStorage.fileExists(filePath)) {
            const currentRecord = filename
              ? this.backupStorage.findBackup(filename)
              : undefined;

            if (!currentRecord) {
              this.backupStorage.removeBackupFile(filePath);
            } else if (filename && currentRecord.status === "validated") {
              this.backupStorage.markStatus(filename, "restore_failed");
            }
          }

          this.logger.warning({
            category: "backup",
            message:
              attempt >= this.config.maxAttemptsPerCycle
                ? "Backup cycle attempt failed"
                : "Backup cycle attempt failed, retry scheduled",
            stage: "attemptFailure",
            details: { attempt, trigger, error: lastError },
            source: "backup-cycle"
          });

          if (attempt >= this.config.maxAttemptsPerCycle) {
            break;
          }

          this.stateService.update({
            currentStage: "retry_wait",
            currentAttempt: attempt,
            lastError
          });

          await this.wait(secondsToMs(this.config.retryDelaySeconds));
        }
      }

      const durationMs = Date.now() - startedMs;
      this.stateService.update({
        cycleRunning: false,
        currentStage: "failed",
        currentAttempt: this.stateService.getState().currentAttempt,
        activeCycleStartedAt: undefined,
        activeCycleTrigger: undefined,
        lastCycleAt: startedAt,
        lastCycleResult: "failed",
        lastError
      });

      this.logger.error({
        category: "backup",
        message: `Backup cycle failed: ${lastError}`,
        stage: "runBackupCycle",
        details: { trigger },
        durationMs,
        source: "backup-cycle"
      });

      throw new Error(lastError);
    } catch (error) {
      const durationMs = Date.now() - startedMs;
      const message = error instanceof Error ? error.message : "Unknown cycle error";
      this.stateService.update({
        cycleRunning: false,
        currentStage: "failed",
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
      currentStage: "interrupted",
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
