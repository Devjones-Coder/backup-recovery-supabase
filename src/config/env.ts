import path from "node:path";
import dotenv from "dotenv";
import { z } from "zod";

import type { AppConfig } from "../types/app";

dotenv.config();

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  API_BEARER_TOKEN: z.string().min(1, "API_BEARER_TOKEN is required"),
  BACKUP_INTERVAL_HOURS: z.coerce.number().positive().default(6),
  SOURCE_DATABASE_URL: z.string().min(1, "SOURCE_DATABASE_URL is required"),
  TARGET_DATABASE_URL: z.string().min(1, "TARGET_DATABASE_URL is required"),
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
  DUMP_TIMEOUT_MINUTES: z.coerce.number().int().positive().default(30),
  MAX_ATTEMPTS_PER_CYCLE: z.coerce.number().int().positive().default(2),
  RETRY_DELAY_SECONDS: z.coerce.number().int().positive().default(30),
  TRUST_PROXY: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  PG_DUMP_PATH: z.string().min(1).default("pg_dump"),
  PG_RESTORE_PATH: z.string().min(1).default("pg_restore"),
  PSQL_PATH: z.string().min(1).default("psql"),
  SQLITE_PATH: z.string().default(path.resolve(process.cwd(), "data", "app.db")),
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

  return {
    port: values.PORT,
    apiBearerToken: values.API_BEARER_TOKEN,
    backupIntervalHours: values.BACKUP_INTERVAL_HOURS,
    sourceDatabaseUrl: values.SOURCE_DATABASE_URL,
    targetDatabaseUrl: values.TARGET_DATABASE_URL,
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
    dumpTimeoutMinutes: values.DUMP_TIMEOUT_MINUTES,
    maxAttemptsPerCycle: values.MAX_ATTEMPTS_PER_CYCLE,
    retryDelaySeconds: values.RETRY_DELAY_SECONDS,
    trustProxy: values.TRUST_PROXY,
    pgDumpPath: values.PG_DUMP_PATH,
    pgRestorePath: values.PG_RESTORE_PATH,
    psqlPath: values.PSQL_PATH,
    sqlitePath: values.SQLITE_PATH,
    nodeEnv: values.NODE_ENV,
    version: values.APP_VERSION
  };
}
