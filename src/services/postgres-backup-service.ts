import fs from "node:fs";

import type { AppConfig, HealthStatus } from "../types/app";
import type { DatabaseConnectionSettingsService } from "./database-connection-settings-service";
import type { LoggerService } from "./logger-service";
import type { ProcessRunResult, ProcessRunner } from "./process-runner";

import { BackupOperationError } from "../utils/backup-errors";
import { parsePostgresConnection } from "../utils/database-url";
import { parseRestoreListSchemas } from "../utils/dump-parser";
import { asBackupOperationError, classifyProcessFailure, truncateOutput } from "../utils/process-errors";
import { sanitizeErrorMessage } from "../utils/security";

export interface DumpExecutionResult {
  filePath: string;
  filename: string;
  durationMs: number;
}

export interface DumpValidationResult {
  listing: string;
  schemaCounts: Record<string, number>;
}

export interface RestoreValidationResult {
  durationMs: number;
}

export class PostgresBackupService {
  public constructor(
    private readonly config: AppConfig,
    private readonly connectionSettings: DatabaseConnectionSettingsService,
    private readonly runner: ProcessRunner,
    private readonly logger: LoggerService
  ) {}

  public async assertBinaryAvailable(command: string, label: string): Promise<void> {
    const result = await this.safeRun({
      command,
      args: ["--version"],
      stage: "preflight"
    });

    if (result.exitCode !== 0) {
      throw new Error(classifyProcessFailure(label, result.stderr, result.timedOut));
    }
  }

  public async createDump(filePath: string, managedSchemas = this.config.managedSchemas): Promise<DumpExecutionResult> {
    const startedAt = Date.now();
    const source = parsePostgresConnection(this.connectionSettings.getSourceDatabaseUrl());
    await this.safeRun({
      command: this.config.pgDumpPath,
      args: [
        "--format=custom",
        "--compress=9",
        "--file",
        filePath,
        ...managedSchemas.flatMap((schema) => ["--schema", schema])
      ],
      env: source.environment,
      timeoutMs: this.config.dumpTimeoutMinutes * 60 * 1000,
      killGraceMs: this.config.processKillGraceSeconds * 1000,
      stage: "dump"
    });

    return {
      filePath,
      filename: filePath.split(/[\\/]/).at(-1) ?? filePath,
      durationMs: Date.now() - startedAt
    };
  }

  public async validateDump(filePath: string, expectedSchemas: string[]): Promise<DumpValidationResult> {
    if (!fs.existsSync(filePath)) {
      throw new BackupOperationError("DUMP_NOT_FOUND", "dump_validation", "Dump file was not created");
    }

    if (fs.statSync(filePath).size <= 0) {
      throw new BackupOperationError("DUMP_EMPTY", "dump_validation", "Dump file is empty");
    }

    const source = parsePostgresConnection(this.connectionSettings.getSourceDatabaseUrl());
    const result = await this.safeRun({
      command: this.config.pgRestorePath,
      args: ["--list", filePath],
      env: source.environment,
      timeoutMs: this.config.validationTimeoutSeconds * 1000,
      killGraceMs: this.config.processKillGraceSeconds * 1000,
      stage: "dump_validation"
    });

    const listing = result.stdout.trim();
    if (!listing) {
      throw new BackupOperationError(
        "DUMP_VALIDATION_FAILED",
        "dump_validation",
        "Dump listing is empty"
      );
    }

    const summaries = parseRestoreListSchemas(listing);
    const schemaCounts = Object.fromEntries(
      summaries.map((summary) => [summary.schema, summary.objectCount])
    );

    for (const schema of expectedSchemas.map((value) => value.toLowerCase())) {
      if (!schemaCounts[schema] || schemaCounts[schema] <= 0) {
        throw new BackupOperationError(
          "DUMP_SCHEMA_MISSING",
          "dump_validation",
          `Expected schema ${schema} was not found in the dump`
        );
      }
    }

    return {
      listing,
      schemaCounts
    };
  }

  public async restoreDump(filePath: string): Promise<RestoreValidationResult> {
    const startedAt = Date.now();
    const target = parsePostgresConnection(this.connectionSettings.getTargetDatabaseUrl());
    const args = [
      "--clean",
      "--if-exists",
      "--exit-on-error",
      "--single-transaction",
      "--verbose",
      "--dbname",
      target.database,
      filePath
    ];

    if (!this.config.restorePreserveOwnership) {
      args.splice(2, 0, "--no-owner");
    }

    if (!this.config.restorePreservePrivileges) {
      args.splice(2, 0, "--no-privileges");
    }

    await this.safeRun({
      command: this.config.pgRestorePath,
      args,
      env: target.environment,
      timeoutMs: this.config.restoreTimeoutMinutes * 60 * 1000,
      killGraceMs: this.config.processKillGraceSeconds * 1000,
      stage: "restore"
    });

    return {
      durationMs: Date.now() - startedAt
    };
  }

  public async validateTarget(): Promise<void> {
    const target = parsePostgresConnection(this.connectionSettings.getTargetDatabaseUrl());
    const selectResult = await this.safeRun({
      command: this.config.psqlPath,
      args: ["-v", "ON_ERROR_STOP=1", "-tAc", "SELECT 1;"],
      env: target.environment,
      timeoutMs: this.config.validationTimeoutSeconds * 1000,
      killGraceMs: this.config.processKillGraceSeconds * 1000,
      stage: "target_validation"
    });

    if (!selectResult.stdout.includes("1")) {
      throw new BackupOperationError(
        "TARGET_VALIDATION_FAILED",
        "target_validation",
        "Destination validation query did not return the expected result"
      );
    }

    const schemaResult = await this.safeRun({
      command: this.config.psqlPath,
      args: [
        "-v",
        "ON_ERROR_STOP=1",
        "-tAc",
        "SELECT schema_name FROM information_schema.schemata WHERE schema_name IN ('public','auth') ORDER BY schema_name;"
      ],
      env: target.environment,
      timeoutMs: this.config.validationTimeoutSeconds * 1000,
      killGraceMs: this.config.processKillGraceSeconds * 1000,
      stage: "target_validation"
    });

    const schemas = schemaResult.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    if (!schemas.includes("public") || !schemas.includes("auth")) {
      throw new BackupOperationError(
        "TARGET_VALIDATION_FAILED",
        "target_validation",
        "Restored target is missing required schemas"
      );
    }
  }

  public async verifyHealthStatuses(source: HealthStatus, target: HealthStatus): Promise<void> {
    if (source.status !== "healthy") {
      throw new BackupOperationError("SOURCE_UNHEALTHY", "health_check", "Source database is not healthy");
    }

    if (target.status !== "healthy") {
      throw new BackupOperationError("TARGET_UNHEALTHY", "health_check", "Target database is not healthy");
    }
  }

  private async safeRun(options: {
    command: string;
    args: string[];
    env?: NodeJS.ProcessEnv;
    timeoutMs?: number;
    killGraceMs?: number;
    stage: string;
  }): Promise<ProcessRunResult> {
    try {
      const result = await this.runner.run(options);
      if (result.exitCode !== 0) {
        throw asBackupOperationError(options.command, options.stage, result.stderr, result.timedOut);
      }

      if (result.stderr) {
        this.logger.info({
          category: result.timedOut ? "process_timeout" : "process",
          message: `Process ${options.command} finished`,
          stage: "process",
          details: {
            command: options.command,
            args: options.args,
            pid: result.pid,
            stderr: truncateOutput(sanitizeErrorMessage(result.stderr))
          },
          source: "postgres-backup"
        });
      }
      if (result.timedOut) {
        this.logger.warning({
          category: "process_termination",
          message: `Process ${options.command} terminated after timeout`,
          stage: options.stage,
          details: {
            command: options.command,
            pid: result.pid
          },
          source: "postgres-backup"
        });
      }
      return result;
    } catch (error) {
      if (error instanceof BackupOperationError) {
        throw error;
      }

      throw new BackupOperationError(
        "UNEXPECTED_ERROR",
        options.stage,
        classifyProcessFailure(options.command, String(error), false)
      );
    }
  }
}
