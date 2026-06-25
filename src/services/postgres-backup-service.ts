import fs from "node:fs";

import type { AppConfig, HealthStatus } from "../types/app";
import type { LoggerService } from "./logger-service";
import type { ProcessRunResult, ProcessRunner } from "./process-runner";

import { parsePostgresConnection } from "../utils/database-url";
import { classifyProcessFailure, truncateOutput } from "../utils/process-errors";
import { sanitizeErrorMessage } from "../utils/security";

export interface DumpExecutionResult {
  filePath: string;
  filename: string;
  durationMs: number;
}

export interface DumpValidationResult {
  checksum: string;
  sizeBytes: number;
}

export interface RestoreValidationResult {
  durationMs: number;
}

export class PostgresBackupService {
  public constructor(
    private readonly config: AppConfig,
    private readonly runner: ProcessRunner,
    private readonly logger: LoggerService
  ) {}

  public async assertBinaryAvailable(command: string, label: string): Promise<void> {
    const result = await this.safeRun({
      command,
      args: ["--version"]
    });

    if (result.exitCode !== 0) {
      throw new Error(classifyProcessFailure(label, result.stderr, result.timedOut));
    }
  }

  public async createDump(filePath: string): Promise<DumpExecutionResult> {
    const startedAt = Date.now();
    const source = parsePostgresConnection(this.config.sourceDatabaseUrl);
    const result = await this.safeRun({
      command: this.config.pgDumpPath,
      args: ["--format=custom", "--file", filePath],
      env: source.environment,
      timeoutMs: this.config.dumpTimeoutMinutes * 60 * 1000
    });

    if (result.exitCode !== 0) {
      throw new Error(classifyProcessFailure("pg_dump", result.stderr, result.timedOut));
    }

    return {
      filePath,
      filename: filePath.split(/[\\/]/).at(-1) ?? filePath,
      durationMs: Date.now() - startedAt
    };
  }

  public async validateDump(filePath: string, expectedSchemas: string[]): Promise<string> {
    if (!fs.existsSync(filePath)) {
      throw new Error("Dump file was not created");
    }

    if (fs.statSync(filePath).size <= 0) {
      throw new Error("Dump file is empty");
    }

    const source = parsePostgresConnection(this.config.sourceDatabaseUrl);
    const result = await this.safeRun({
      command: this.config.pgRestorePath,
      args: ["--list", filePath],
      env: source.environment,
      timeoutMs: this.config.dumpTimeoutMinutes * 60 * 1000
    });

    if (result.exitCode !== 0) {
      throw new Error(classifyProcessFailure("pg_restore --list", result.stderr, result.timedOut));
    }

    const listing = result.stdout.trim();
    if (!listing) {
      throw new Error("Dump listing is empty");
    }

    for (const schema of expectedSchemas) {
      const regex = new RegExp(`\\b${schema}\\b`, "i");
      if (!regex.test(listing)) {
        throw new Error(`Expected schema ${schema} was not found in the dump`);
      }
    }

    return listing;
  }

  public async restoreDump(filePath: string): Promise<RestoreValidationResult> {
    const startedAt = Date.now();
    const target = parsePostgresConnection(this.config.targetDatabaseUrl);
    const result = await this.safeRun({
      command: this.config.pgRestorePath,
      args: [
        "--clean",
        "--if-exists",
        "--no-owner",
        "--no-privileges",
        "--exit-on-error",
        "--verbose",
        "--dbname",
        target.database,
        filePath
      ],
      env: target.environment,
      timeoutMs: this.config.dumpTimeoutMinutes * 60 * 1000
    });

    if (result.exitCode !== 0) {
      throw new Error(classifyProcessFailure("pg_restore", result.stderr, result.timedOut));
    }

    return {
      durationMs: Date.now() - startedAt
    };
  }

  public async validateTarget(): Promise<void> {
    const target = parsePostgresConnection(this.config.targetDatabaseUrl);
    const selectResult = await this.safeRun({
      command: this.config.psqlPath,
      args: ["-v", "ON_ERROR_STOP=1", "-tAc", "SELECT 1;"],
      env: target.environment,
      timeoutMs: this.config.dumpTimeoutMinutes * 60 * 1000
    });

    if (selectResult.exitCode !== 0 || !selectResult.stdout.includes("1")) {
      throw new Error(classifyProcessFailure("psql", selectResult.stderr, selectResult.timedOut));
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
      timeoutMs: this.config.dumpTimeoutMinutes * 60 * 1000
    });

    if (schemaResult.exitCode !== 0) {
      throw new Error(classifyProcessFailure("psql", schemaResult.stderr, schemaResult.timedOut));
    }

    const schemas = schemaResult.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    if (!schemas.includes("public") || !schemas.includes("auth")) {
      throw new Error("Restored target is missing required schemas");
    }
  }

  public async verifyHealthStatuses(source: HealthStatus, target: HealthStatus): Promise<void> {
    if (source.status !== "healthy") {
      throw new Error("Source database is not healthy");
    }

    if (target.status !== "healthy") {
      throw new Error("Target database is not healthy");
    }
  }

  private async safeRun(options: {
    command: string;
    args: string[];
    env?: NodeJS.ProcessEnv;
    timeoutMs?: number;
  }): Promise<ProcessRunResult> {
    try {
      const result = await this.runner.run(options);
      if (result.stderr) {
        this.logger.info({
          category: "process",
          message: `Process ${options.command} finished`,
          stage: "process",
          details: {
            command: options.command,
            args: options.args,
            stderr: truncateOutput(sanitizeErrorMessage(result.stderr))
          },
          source: "postgres-backup"
        });
      }
      return result;
    } catch (error) {
      throw new Error(classifyProcessFailure(options.command, String(error), false));
    }
  }
}
