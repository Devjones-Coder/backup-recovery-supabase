export type BackupErrorCode =
  | "DUMP_TIMEOUT"
  | "DUMP_FAILED"
  | "DUMP_EMPTY"
  | "DUMP_NOT_FOUND"
  | "DUMP_VALIDATION_FAILED"
  | "DUMP_SCHEMA_MISSING"
  | "RESTORE_TIMEOUT"
  | "RESTORE_FAILED"
  | "TARGET_VALIDATION_TIMEOUT"
  | "TARGET_VALIDATION_FAILED"
  | "SOURCE_UNHEALTHY"
  | "TARGET_UNHEALTHY"
  | "PROCESS_BINARY_MISSING"
  | "UNEXPECTED_ERROR";

export class BackupOperationError extends Error {
  public constructor(
    public readonly code: BackupErrorCode,
    public readonly stage: string,
    message: string
  ) {
    super(message);
    this.name = "BackupOperationError";
  }
}
