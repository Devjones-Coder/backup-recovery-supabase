import { sanitizeErrorMessage } from "./security";
import { BackupOperationError, type BackupErrorCode } from "./backup-errors";

export function truncateOutput(text: string, maxLength = 4000): string {
  if (text.length <= maxLength) {
    return text;
  }

  return `${text.slice(0, maxLength)}... [truncated]`;
}

export function classifyProcessFailure(command: string, stderr: string, timedOut: boolean): string {
  const safeStderr = sanitizeErrorMessage(stderr);
  const lowered = safeStderr.toLowerCase();

  if (timedOut) {
    return `${command} timed out`;
  }

  if (lowered.includes("enoent") || lowered.includes("not recognized") || lowered.includes("no such file")) {
    return `${command} is not installed or not available in PATH`;
  }

  if (lowered.includes("password authentication failed")) {
    return `Invalid credential while running ${command}`;
  }

  if (lowered.includes("could not translate host name") || lowered.includes("name or service not known")) {
    return `Host unavailable while running ${command}`;
  }

  if (lowered.includes("no space left on device")) {
    return `Insufficient disk space while running ${command}`;
  }

  if (lowered.includes("permission denied")) {
    return `Permission denied while running ${command}`;
  }

  if (lowered.includes("unsupported version") || lowered.includes("server version mismatch")) {
    return `Incompatible PostgreSQL tool version for ${command}`;
  }

  return `${command} failed: ${truncateOutput(safeStderr || "Unknown process error")}`;
}

export function classifyProcessFailureCode(command: string, timedOut: boolean): BackupErrorCode {
  if (timedOut) {
    if (command.includes("pg_dump")) {
      return "DUMP_TIMEOUT";
    }

    if (command.includes("pg_restore")) {
      return "RESTORE_TIMEOUT";
    }

    return "TARGET_VALIDATION_TIMEOUT";
  }

  if (command.includes("pg_dump")) {
    return "DUMP_FAILED";
  }

  if (command.includes("pg_restore")) {
    return "RESTORE_FAILED";
  }

  return "TARGET_VALIDATION_FAILED";
}

export function asBackupOperationError(
  command: string,
  stage: string,
  stderr: string,
  timedOut: boolean
): BackupOperationError {
  return new BackupOperationError(
    classifyProcessFailureCode(command, timedOut),
    stage,
    classifyProcessFailure(command, stderr, timedOut)
  );
}
