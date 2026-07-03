export type LogLevel = "info" | "warning" | "error";

export interface AppConfig {
  port: number;
  apiBearerToken: string;
  backupIntervalHours: number;
  sourceDatabaseUrl: string;
  targetDatabaseUrl: string;
  managedSchemas: string[];
  backupWindowStart?: string;
  backupWindowEnd?: string;
  backupsDirectory: string;
  maxBackups: number;
  maxLogRecords: number;
  appTimezone: string;
  healthCheckIntervalSeconds: number;
  maxAuthFailures: number;
  authBlockHours: number;
  webhookUrl?: string;
  webhookSecret?: string;
  webhookTimeoutSeconds: number;
  webhookMaxAttempts: number;
  webhookRetryDelaySeconds: number;
  webhookNotifySuccess: boolean;
  dumpTimeoutMinutes: number;
  restoreTimeoutMinutes: number;
  validationTimeoutSeconds: number;
  processKillGraceSeconds: number;
  maxAttemptsPerCycle: number;
  retryDelaySeconds: number;
  resetManagedSchemasBeforeRestore: boolean;
  schemaCorrectionMaxPasses: number;
  restorePreserveOwnership: boolean;
  restorePreservePrivileges: boolean;
  trustProxy: boolean;
  dashboardPassword: string;
  dashboardSessionTtlHours: number;
  pgDumpPath: string;
  pgRestorePath: string;
  psqlPath: string;
  sqlitePath: string;
  deferStartupChecks: boolean;
  nodeEnv: string;
  version: string;
}

export interface AppLogRecord {
  id: number;
  timestamp: string;
  level: LogLevel;
  category: string;
  message: string;
  stage: string;
  details?: Record<string, unknown> | null;
  durationMs?: number | null;
  source: string;
}

export interface CycleStatus {
  status: "idle" | "running" | "success" | "failed" | "interrupted";
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
  trigger?: "manual" | "scheduled" | "startup";
  error?: string;
}

export interface HealthStatus {
  target: "source" | "target";
  status: "healthy" | "unhealthy" | "unknown";
  latencyMs?: number;
  checkedAt?: string;
  error?: string;
}

export interface PersistedState {
  backupsPaused: boolean;
  cycleRunning: boolean;
  cycleId?: string;
  currentStage?: string;
  currentAttempt?: number;
  lastCycleAt?: string;
  lastCycleResult?: string;
  nextCycleAt?: string;
  lastError?: string;
  activeCycleStartedAt?: string;
  activeCycleTrigger?: string;
  lastDumpFilename?: string;
  lastDumpSizeBytes?: number;
  lastDumpChecksum?: string;
  lastSuccessfulBackupAt?: string;
  lastSuccessfulRestoreAt?: string;
  lastDumpDurationMs?: number;
  lastRestoreDurationMs?: number;
  lastValidatedDumpAt?: string;
  backupCount?: number;
}

export interface RuntimeSettings {
  backupIntervalHours: number;
  maxBackups: number;
  backupWindowStart?: string;
  backupWindowEnd?: string;
  sourceDatabaseUrl: string;
  targetDatabaseUrl: string;
}

export type BackupRecordStatus = "validated" | "restored" | "restore_failed";

export interface BackupRecord {
  id: number;
  filename: string;
  sizeBytes: number;
  createdAt: string;
  checksum?: string | null;
  status: BackupRecordStatus;
  validatedAt?: string | null;
  restoredAt?: string | null;
}

export type NotificationEvent =
  | "backup_cycle_failed"
  | "backup_cycle_succeeded"
  | "webhook_test";

export interface NotificationRecord {
  id: number;
  cycleId: string;
  event: NotificationEvent;
  timestamp: string;
  delivered: boolean;
  attemptCount: number;
  lastHttpStatus?: number | null;
  lastError?: string | null;
}

export interface CycleExecutionResult {
  cycleId: string;
  status: "success" | "failed";
  stage: string;
  attempt: number;
  startedAt: string;
  durationMs: number;
  filename?: string;
  checksum?: string;
  sizeBytes?: number;
  dumpDurationMs?: number;
  restoreDurationMs?: number;
  backupCount?: number;
}
