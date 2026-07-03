import path from "node:path";
import dotenv from "dotenv";
import { z } from "zod";

import type { AppConfig } from "../types/app";

dotenv.config();

const schemaIdentifier = /^[A-Za-z_][A-Za-z0-9_]*$/;
const timeWindowPattern = /^([01]\d|2[0-3]):[0-5]\d$/;

function parseManagedSchemas(value: string): string[] {
  const parsed = value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => item.toLowerCase());

  if (parsed.length === 0) {
    throw new Error("MANAGED_SCHEMAS must contain at least one schema");
  }

  const unique = [...new Set(parsed)];
  const invalid = unique.find((schema) => !schemaIdentifier.test(schema));

  if (invalid) {
    throw new Error(`Invalid schema identifier in MANAGED_SCHEMAS: ${invalid}`);
  }

  return unique;
}

function parseOptionalTimeWindow(value: string): string | undefined {
  const trimmed = value.trim();

  if (!trimmed) {
    return undefined;
  }

  if (!timeWindowPattern.test(trimmed)) {
    throw new Error(`Invalid time window value: ${trimmed}`);
  }

  return trimmed;
}

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  API_BEARER_TOKEN: z.string().min(1, "API_BEARER_TOKEN is required"),
  BACKUP_INTERVAL_HOURS: z.coerce.number().positive().default(6),
  SOURCE_DATABASE_URL: z.string().min(1, "SOURCE_DATABASE_URL is required"),
  TARGET_DATABASE_URL: z.string().min(1, "TARGET_DATABASE_URL is required"),
  MANAGED_SCHEMAS: z
    .string()
    .default("public,auth")
    .transform((value, ctx) => {
      try {
        return parseManagedSchemas(value);
      } catch (error) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: error instanceof Error ? error.message : "Invalid MANAGED_SCHEMAS value"
        });
        return z.NEVER;
      }
    }),
  BACKUP_WINDOW_START: z
    .string()
    .default("")
    .transform((value, ctx) => {
      try {
        return parseOptionalTimeWindow(value);
      } catch (error) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: error instanceof Error ? error.message : "Invalid BACKUP_WINDOW_START value"
        });
        return z.NEVER;
      }
    }),
  BACKUP_WINDOW_END: z
    .string()
    .default("")
    .transform((value, ctx) => {
      try {
        return parseOptionalTimeWindow(value);
      } catch (error) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: error instanceof Error ? error.message : "Invalid BACKUP_WINDOW_END value"
        });
        return z.NEVER;
      }
    }),
  BACKUPS_DIRECTORY: z.string().min(1).default("./backups"),
  MAX_BACKUPS: z.coerce.number().int().positive().default(50),
  MAX_LOG_RECORDS: z.coerce.number().int().min(1).max(100).default(100),
  APP_TIMEZONE: z.string().min(1).default("America/Fortaleza"),
  HEALTH_CHECK_INTERVAL_SECONDS: z.coerce.number().int().positive().default(60),
  MAX_AUTH_FAILURES: z.coerce.number().int().positive().default(10),
  AUTH_BLOCK_HOURS: z.coerce.number().nonnegative().default(24),
  WEBHOOK_URL: z.string().optional().or(z.literal("")),
  WEBHOOK_SECRET: z.string().optional().or(z.literal("")),
  WEBHOOK_TIMEOUT_SECONDS: z.coerce.number().int().positive().default(15),
  WEBHOOK_MAX_ATTEMPTS: z.coerce.number().int().positive().default(3),
  WEBHOOK_RETRY_DELAY_SECONDS: z.coerce.number().int().positive().default(10),
  WEBHOOK_NOTIFY_SUCCESS: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  DUMP_TIMEOUT_MINUTES: z.coerce.number().int().positive().default(30),
  RESTORE_TIMEOUT_MINUTES: z.coerce.number().int().positive().default(30),
  VALIDATION_TIMEOUT_SECONDS: z.coerce.number().int().positive().default(60),
  PROCESS_KILL_GRACE_SECONDS: z.coerce.number().int().positive().default(5),
  MAX_ATTEMPTS_PER_CYCLE: z.coerce.number().int().positive().default(2),
  RETRY_DELAY_SECONDS: z.coerce.number().int().positive().default(30),
  RESET_MANAGED_SCHEMAS_BEFORE_RESTORE: z
    .enum(["true", "false"])
    .default("true")
    .transform((value) => value === "true"),
  SCHEMA_CORRECTION_MAX_PASSES: z.coerce.number().int().min(0).max(5).default(1),
  RESTORE_PRESERVE_OWNERSHIP: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  RESTORE_PRESERVE_PRIVILEGES: z
    .enum(["true", "false"])
    .default("true")
    .transform((value) => value === "true"),
  TRUST_PROXY: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  DASHBOARD_PASSWORD: z.string().min(1).default("d74108520963"),
  DASHBOARD_SESSION_TTL_HOURS: z.coerce.number().int().positive().default(12),
  PG_DUMP_PATH: z.string().min(1).default("pg_dump"),
  PG_RESTORE_PATH: z.string().min(1).default("pg_restore"),
  PSQL_PATH: z.string().min(1).default("psql"),
  SQLITE_PATH: z.string().default(path.resolve(process.cwd(), "data", "app.db")),
  DEFER_STARTUP_CHECKS: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  NODE_ENV: z.string().default("development"),
  APP_VERSION: z.string().default("1.0.0")
});

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);

  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ");

    throw new Error(`Invalid environment configuration: ${details}`);
  }

  const values = parsed.data;

  if ((values.BACKUP_WINDOW_START && !values.BACKUP_WINDOW_END) || (!values.BACKUP_WINDOW_START && values.BACKUP_WINDOW_END)) {
    throw new Error("Invalid environment configuration: BACKUP_WINDOW_START and BACKUP_WINDOW_END must be defined together");
  }

  return {
    port: values.PORT,
    apiBearerToken: values.API_BEARER_TOKEN,
    backupIntervalHours: values.BACKUP_INTERVAL_HOURS,
    sourceDatabaseUrl: values.SOURCE_DATABASE_URL,
    targetDatabaseUrl: values.TARGET_DATABASE_URL,
    managedSchemas: values.MANAGED_SCHEMAS,
    backupWindowStart: values.BACKUP_WINDOW_START,
    backupWindowEnd: values.BACKUP_WINDOW_END,
    backupsDirectory: values.BACKUPS_DIRECTORY,
    maxBackups: values.MAX_BACKUPS,
    maxLogRecords: values.MAX_LOG_RECORDS,
    appTimezone: values.APP_TIMEZONE,
    healthCheckIntervalSeconds: values.HEALTH_CHECK_INTERVAL_SECONDS,
    maxAuthFailures: values.MAX_AUTH_FAILURES,
    authBlockHours: values.AUTH_BLOCK_HOURS,
    webhookUrl: values.WEBHOOK_URL || undefined,
    webhookSecret: values.WEBHOOK_SECRET || undefined,
    webhookTimeoutSeconds: values.WEBHOOK_TIMEOUT_SECONDS,
    webhookMaxAttempts: values.WEBHOOK_MAX_ATTEMPTS,
    webhookRetryDelaySeconds: values.WEBHOOK_RETRY_DELAY_SECONDS,
    webhookNotifySuccess: values.WEBHOOK_NOTIFY_SUCCESS,
    dumpTimeoutMinutes: values.DUMP_TIMEOUT_MINUTES,
    restoreTimeoutMinutes: values.RESTORE_TIMEOUT_MINUTES,
    validationTimeoutSeconds: values.VALIDATION_TIMEOUT_SECONDS,
    processKillGraceSeconds: values.PROCESS_KILL_GRACE_SECONDS,
    maxAttemptsPerCycle: values.MAX_ATTEMPTS_PER_CYCLE,
    retryDelaySeconds: values.RETRY_DELAY_SECONDS,
    resetManagedSchemasBeforeRestore: values.RESET_MANAGED_SCHEMAS_BEFORE_RESTORE,
    schemaCorrectionMaxPasses: values.SCHEMA_CORRECTION_MAX_PASSES,
    restorePreserveOwnership: values.RESTORE_PRESERVE_OWNERSHIP,
    restorePreservePrivileges: values.RESTORE_PRESERVE_PRIVILEGES,
    trustProxy: values.TRUST_PROXY,
    dashboardPassword: values.DASHBOARD_PASSWORD,
    dashboardSessionTtlHours: values.DASHBOARD_SESSION_TTL_HOURS,
    pgDumpPath: values.PG_DUMP_PATH,
    pgRestorePath: values.PG_RESTORE_PATH,
    psqlPath: values.PSQL_PATH,
    sqlitePath: values.SQLITE_PATH,
    deferStartupChecks: values.DEFER_STARTUP_CHECKS,
    nodeEnv: values.NODE_ENV,
    version: values.APP_VERSION
  };
}
