import type { AppConfig } from "../types/app";
import type { BackupStorageService } from "./backup-storage-service";
import type { LoggerService } from "./logger-service";
import type { PostgresBackupService } from "./postgres-backup-service";

export class PreflightService {
  public constructor(
    private readonly config: AppConfig,
    private readonly storage: BackupStorageService,
    private readonly postgresBackup: PostgresBackupService,
    private readonly logger: LoggerService
  ) {}

  public async run(): Promise<void> {
    this.storage.ensureBackupsDirectoryAccessible();
    await this.postgresBackup.assertBinaryAvailable(this.config.pgDumpPath, "pg_dump");
    await this.postgresBackup.assertBinaryAvailable(this.config.pgRestorePath, "pg_restore");
    await this.postgresBackup.assertBinaryAvailable(this.config.psqlPath, "psql");

    this.logger.info({
      category: "startup",
      message: "Backup prerequisites verified",
      stage: "preflight",
      source: "preflight"
    });
  }
}
