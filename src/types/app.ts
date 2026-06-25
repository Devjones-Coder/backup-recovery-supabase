export type LogLevel = "info" | "warning" | "error";

export interface AppConfig {
  port: number;
  apiBearerToken: string;
  backupIntervalHours: number;
  sourceDatabaseUrl: string;
  targetDatabaseUrl: string;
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
  dumpTimeoutMinutes: number;
  maxAttemptsPerCycle: number;
  retryDelaySeconds: number;
  trustProxy: boolean;
  pgDumpPath: string;
  pgRestorePath: string;
  psqlPath: string;
  sqlitePath: string;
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
