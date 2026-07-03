import crypto from "node:crypto";

import type { AppConfig, CycleExecutionResult, HealthStatus } from "../types/app";
import type { BackupManifest, DatabaseSnapshot, DatabaseValidationReport } from "../types/backup-validation";
import { BackupOperationError } from "../utils/backup-errors";
import { nowIso, secondsToMs } from "../utils/time";
import type { BackupStorageService } from "./backup-storage-service";
import type { DatabaseSnapshotService } from "./database-snapshot-service";
import type { HealthService } from "./health-service";
import type { LoggerService } from "./logger-service";
import type { NotificationService } from "./notification-service";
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
    private readonly snapshotService: DatabaseSnapshotService,
    private readonly notificationService: NotificationService,
    private readonly wait: WaitFunction = async (ms) =>
      new Promise((resolve) => setTimeout(resolve, ms))
  ) {}

  public async runBackupCycle(trigger: "manual" | "scheduled" | "startup"): Promise<CycleExecutionResult> {
    const current = this.stateService.getState();

    if (current.backupsPaused) {
      throw new BackupPausedError("Backup cycles are paused");
    }

    if (current.cycleRunning) {
      throw new BackupConflictError("A backup cycle is already running");
    }

    const cycleId = crypto.randomUUID();
    const startedAt = nowIso();
    const startedMs = Date.now();

    this.stateService.update({
      cycleId,
      cycleRunning: true,
      currentStage: "health_check",
      currentAttempt: 0,
      activeCycleStartedAt: startedAt,
      activeCycleTrigger: trigger,
      lastError: undefined
    });

    this.logger.info({
      category: "backup",
      message: "Backup cycle started",
      stage: "runBackupCycle",
      details: { trigger, cycleId },
      source: "backup-cycle"
    });

    let sourceHealth: HealthStatus = this.healthService.getStatus("source");
    let targetHealth: HealthStatus = this.healthService.getStatus("target");
    let sourceSnapshot: DatabaseSnapshot | undefined;
    let attempt = 0;
    let filename: string | undefined;
    let filePath: string | undefined;
    let checksum: string | undefined;
    let sizeBytes: number | undefined;
    let dumpDurationMs: number | undefined;
    let restoreDurationMs: number | undefined;
    let targetSnapshot: DatabaseSnapshot | undefined;
    let validationReports: DatabaseValidationReport[] = [];
    let correctionPasses = 0;
    let manifest: BackupManifest | undefined;
    let backupCount = this.backupStorage.countBackups();

    try {
      sourceHealth = await this.healthService.runCheck("source");
      targetHealth = await this.healthService.runCheck("target");
      await this.postgresBackup.verifyHealthStatuses(sourceHealth, targetHealth);
      this.stateService.update({
        cycleId,
        currentStage: "source_snapshot"
      });
      sourceSnapshot = await this.snapshotService.captureSourceSnapshot();

      while (attempt < this.config.maxAttemptsPerCycle) {
        attempt += 1;
        this.stateService.update({
          cycleId,
          currentAttempt: attempt,
          currentStage: "dump"
        });

        this.logger.info({
          category: "backup",
          message: `Dump attempt ${attempt} started`,
          stage: "dump",
          details: { cycleId, attempt, trigger },
          source: "backup-cycle"
        });

        filename = undefined;
        filePath = undefined;
        checksum = undefined;
        sizeBytes = undefined;
        dumpDurationMs = undefined;
        restoreDurationMs = undefined;
        targetSnapshot = undefined;
        validationReports = [];
        correctionPasses = 0;
        manifest = undefined;

        try {
          ({ filename, filePath } = this.backupStorage.createDumpFilePath());
          const dump = await this.postgresBackup.createDump(filePath);
          dumpDurationMs = dump.durationMs;

          this.logger.info({
            category: "backup",
            message: "Dump completed",
            stage: "dump",
            details: { cycleId, attempt, filename: dump.filename },
            durationMs: dump.durationMs,
            source: "backup-cycle"
          });

          this.stateService.update({
            cycleId,
            currentStage: "dump_validation",
            lastDumpFilename: filename,
            lastDumpDurationMs: dump.durationMs
          });

          const validation = await this.postgresBackup.validateDump(filePath, this.snapshotService.getManagedSchemas());
          checksum = this.backupStorage.computeChecksum(filePath);
          sizeBytes = this.backupStorage.getFileSize(filePath);
          const validatedAt = nowIso();

          this.backupStorage.registerManagedBackup({
            filename,
            sizeBytes,
            checksum,
            status: "validated",
            validatedAt
          });

          this.logger.info({
            category: "dump_validation",
            message: "Dump validation completed",
            stage: "dump_validation",
            details: {
              cycleId,
              attempt,
              filename,
              checksum,
              sizeBytes,
              schemaCounts: validation.schemaCounts
            },
            source: "backup-cycle"
          });

          this.stateService.update({
            cycleId,
            currentStage: "restore",
            lastDumpFilename: filename,
            lastDumpSizeBytes: sizeBytes,
            lastDumpChecksum: checksum,
            lastValidatedDumpAt: validatedAt,
            lastSuccessfulBackupAt: validatedAt
          });

          manifest = {
            version: 2,
            cycleId,
            filename,
            managedSchemas: this.snapshotService.getManagedSchemas(),
            createdAt: validatedAt,
            updatedAt: validatedAt,
            status: "validated",
            checksum,
            sizeBytes,
            dumpDurationMs,
            correctionPasses: 0,
            dumpValidation: {
              schemaCounts: validation.schemaCounts,
              listingHash: this.hashText(validation.listing)
            },
            sourceSnapshot,
            validationReports: []
          };
          this.backupStorage.writeManifest(filename, manifest);

          this.stateService.update({
            cycleId,
            currentStage: "target_reset"
          });
          await this.snapshotService.resetTargetSchemas();

          const restore = await this.postgresBackup.restoreDump(filePath);
          restoreDurationMs = restore.durationMs;

          this.logger.info({
            category: "backup",
            message: "Restore completed",
            stage: "restore",
            details: { cycleId, attempt, filename },
            durationMs: restore.durationMs,
            source: "backup-cycle"
          });

          this.stateService.update({
            cycleId,
            currentStage: "target_validation",
            lastRestoreDurationMs: restore.durationMs
          });

          targetSnapshot = await this.snapshotService.captureTargetSnapshot();
          validationReports.push(this.snapshotService.compare(sourceSnapshot, targetSnapshot));

          while (
            !validationReports.at(-1)?.matched &&
            correctionPasses < this.config.schemaCorrectionMaxPasses
          ) {
            correctionPasses += 1;

            this.logger.warning({
              category: "schema_correction",
              message: "Restore drift detected, running corrective restore pass",
              stage: "schema_correction",
              details: {
                cycleId,
                attempt,
                correctionPass: correctionPasses,
                differences: validationReports.at(-1)?.summary.totalDifferences
              },
              source: "backup-cycle"
            });

            this.stateService.update({
              cycleId,
              currentStage: "schema_correction"
            });

            await this.snapshotService.resetTargetSchemas();
            const correctiveRestore = await this.postgresBackup.restoreDump(filePath);
            restoreDurationMs += correctiveRestore.durationMs;

            this.stateService.update({
              cycleId,
              currentStage: "target_validation",
              lastRestoreDurationMs: restoreDurationMs
            });

            targetSnapshot = await this.snapshotService.captureTargetSnapshot();
            validationReports.push(this.snapshotService.compare(sourceSnapshot, targetSnapshot));
          }

          const latestValidation = validationReports.at(-1);
          if (!latestValidation) {
            throw new BackupOperationError(
              "TARGET_VALIDATION_FAILED",
              "target_validation",
              "Target validation did not produce a comparison report"
            );
          }

          if (!latestValidation.matched) {
            throw new BackupOperationError(
              "TARGET_VALIDATION_FAILED",
              "target_validation",
              this.snapshotService.formatValidationFailure(latestValidation)
            );
          }

          const restoredAt = nowIso();
          this.backupStorage.markStatus(filename, "restored", restoredAt);
          this.persistManifestSuccess(manifest, targetSnapshot, validationReports, correctionPasses, restoreDurationMs, restoredAt);

          this.logger.info({
            category: "target_validation",
            message: "Target validation completed",
            stage: "target_validation",
            details: {
              cycleId,
              attempt,
              filename,
              correctionPasses,
              validationHash: latestValidation.targetHash
            },
            source: "backup-cycle"
          });

          this.stateService.update({
            cycleId,
            currentStage: "retention",
            lastSuccessfulRestoreAt: restoredAt
          });

          const kept = this.backupStorage.applyRetention(filename);
          backupCount = kept.length;
          const durationMs = Date.now() - startedMs;

          const successResult: CycleExecutionResult = {
            cycleId,
            status: "success",
            stage: "completed",
            attempt,
            startedAt,
            durationMs,
            filename,
            checksum,
            sizeBytes,
            dumpDurationMs,
            restoreDurationMs,
            backupCount
          };

          this.stateService.update({
            cycleId,
            cycleRunning: false,
            currentStage: "webhook",
            currentAttempt: attempt,
            activeCycleStartedAt: undefined,
            activeCycleTrigger: undefined,
            lastCycleAt: startedAt,
            lastCycleResult: "success",
            backupCount
          });

          await this.notificationService.notifySuccess(successResult);

          this.stateService.update({
            cycleId,
            cycleRunning: false,
            currentStage: "completed",
            currentAttempt: attempt,
            activeCycleStartedAt: undefined,
            activeCycleTrigger: undefined,
            lastCycleAt: startedAt,
            lastCycleResult: "success",
            backupCount
          });

          this.logger.info({
            category: "backup",
            message: "Backup cycle finished",
            stage: "runBackupCycle",
            details: { cycleId, trigger, result: "success", attempt, filename },
            durationMs,
            source: "backup-cycle"
          });

          return successResult;
        } catch (error) {
          const normalizedError = this.normalizeError(error, "dump");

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

          this.persistManifestFailure(
            manifest,
            filename,
            normalizedError,
            validationReports,
            targetSnapshot,
            correctionPasses,
            restoreDurationMs
          );

          this.stateService.update({
            cycleId,
            currentAttempt: attempt,
            currentStage: attempt >= this.config.maxAttemptsPerCycle ? "failed" : "dump",
            lastError: normalizedError.message
          });

          this.logger.warning({
            category: normalizedError.code.includes("TIMEOUT") ? "process_timeout" : "backup",
            message:
              attempt >= this.config.maxAttemptsPerCycle
                ? "Backup cycle attempt failed"
                : "Backup cycle attempt failed, retry scheduled",
            stage: normalizedError.stage,
            details: {
              cycleId,
              attempt,
              trigger,
              error: normalizedError.message,
              errorCode: normalizedError.code
            },
            source: "backup-cycle"
          });

          if (attempt >= this.config.maxAttemptsPerCycle) {
            throw normalizedError;
          }

          await this.wait(secondsToMs(this.config.retryDelaySeconds));
        }
      }

      throw new BackupOperationError("UNEXPECTED_ERROR", "failed", "Backup cycle failed");
    } catch (error) {
      const durationMs = Date.now() - startedMs;
      const normalizedError = this.normalizeError(error, "failed");

      this.stateService.update({
        cycleId,
        cycleRunning: false,
        currentStage: "webhook",
        currentAttempt: attempt,
        activeCycleStartedAt: undefined,
        activeCycleTrigger: undefined,
        lastCycleAt: startedAt,
        lastCycleResult: "failed",
        lastError: normalizedError.message
      });

      await this.notificationService.notifyFailure({
        cycleId,
        stage: normalizedError.stage,
        attempt,
        maxAttempts: this.config.maxAttemptsPerCycle,
        errorCode: normalizedError.code,
        message: normalizedError.message,
        durationMs,
        sourceStatus: sourceHealth.status,
        targetStatus: targetHealth.status
      });

      this.stateService.update({
        cycleId,
        cycleRunning: false,
        currentStage: "failed",
        currentAttempt: attempt,
        activeCycleStartedAt: undefined,
        activeCycleTrigger: undefined,
        lastCycleAt: startedAt,
        lastCycleResult: "failed",
        lastError: normalizedError.message
      });

      this.logger.error({
        category: "backup",
        message: `Backup cycle failed: ${normalizedError.message}`,
        stage: normalizedError.stage,
        details: {
          cycleId,
          trigger,
          errorCode: normalizedError.code,
          attempt
        },
        durationMs,
        source: "backup-cycle"
      });

      throw normalizedError;
    }
  }

  public recoverInterruptedCycle(): void {
    const state = this.stateService.getState();

    if (!state.cycleRunning) {
      return;
    }

    this.stateService.update({
      cycleRunning: false,
      currentStage: "failed",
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
      details: { previousTrigger: state.activeCycleTrigger, cycleId: state.cycleId },
      source: "backup-cycle"
    });
  }

  private normalizeError(error: unknown, fallbackStage: string): BackupOperationError {
    if (error instanceof BackupOperationError) {
      return error;
    }

    if (error instanceof Error) {
      return new BackupOperationError("UNEXPECTED_ERROR", fallbackStage, error.message);
    }

    return new BackupOperationError("UNEXPECTED_ERROR", fallbackStage, "Unknown cycle error");
  }

  private hashText(value: string): string {
    return crypto.createHash("sha256").update(value).digest("hex");
  }

  private persistManifestSuccess(
    manifest: BackupManifest | undefined,
    targetSnapshot: DatabaseSnapshot | undefined,
    validationReports: DatabaseValidationReport[],
    correctionPasses: number,
    restoreDurationMs: number | undefined,
    restoredAt: string
  ): void {
    if (!manifest) {
      return;
    }

    manifest.status = "restored";
    manifest.updatedAt = restoredAt;
    manifest.restoreDurationMs = restoreDurationMs;
    manifest.correctionPasses = correctionPasses;
    manifest.targetSnapshot = targetSnapshot;
    manifest.validationReports = validationReports;
    manifest.lastSuccessfulRestoreAt = restoredAt;
    delete manifest.error;
    this.backupStorage.writeManifest(manifest.filename, manifest);
  }

  private persistManifestFailure(
    manifest: BackupManifest | undefined,
    filename: string | undefined,
    error: BackupOperationError,
    validationReports: DatabaseValidationReport[],
    targetSnapshot: DatabaseSnapshot | undefined,
    correctionPasses: number,
    restoreDurationMs: number | undefined
  ): void {
    if (!manifest || !filename) {
      return;
    }

    manifest.status = "restore_failed";
    manifest.updatedAt = nowIso();
    manifest.restoreDurationMs = restoreDurationMs;
    manifest.correctionPasses = correctionPasses;
    manifest.targetSnapshot = targetSnapshot;
    manifest.validationReports = validationReports;
    manifest.error = {
      code: error.code,
      stage: error.stage,
      message: error.message,
      at: manifest.updatedAt
    };
    this.backupStorage.writeManifest(filename, manifest);
  }
}
