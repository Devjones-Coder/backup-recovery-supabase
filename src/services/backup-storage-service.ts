import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

import type { AppConfig, BackupRecord, BackupRecordStatus } from "../types/app";
import type { BackupRepository } from "../repositories/backup-repository";
import type { LoggerService } from "./logger-service";
import { formatTimestampForFilename } from "../utils/timezone";
import { nowIso } from "../utils/time";

export class BackupStorageService {
  public constructor(
    private readonly config: AppConfig,
    private readonly repository: BackupRepository,
    private readonly logger: LoggerService
  ) {}

  public ensureBackupsDirectoryAccessible(): void {
    const directory = this.getDirectoryPath();
    fs.mkdirSync(directory, { recursive: true });
    fs.accessSync(directory, fs.constants.R_OK | fs.constants.W_OK);
  }

  public createDumpFilePath(date = new Date()): { filePath: string; filename: string } {
    const filename = `${formatTimestampForFilename(date, this.config.appTimezone)}.dump`;
    return {
      filename,
      filePath: path.join(this.getDirectoryPath(), filename)
    };
  }

  public fileExists(filePath: string): boolean {
    return fs.existsSync(filePath);
  }

  public getFileSize(filePath: string): number {
    return fs.statSync(filePath).size;
  }

  public computeChecksum(filePath: string): string {
    const hash = crypto.createHash("sha256");
    const data = fs.readFileSync(filePath);
    hash.update(data);
    return hash.digest("hex");
  }

  public registerManagedBackup(input: {
    filename: string;
    sizeBytes: number;
    checksum?: string;
    status: BackupRecordStatus;
    createdAt?: string;
    validatedAt?: string;
    restoredAt?: string;
  }): void {
    this.repository.upsert({
      filename: input.filename,
      sizeBytes: input.sizeBytes,
      createdAt: input.createdAt ?? nowIso(),
      checksum: input.checksum,
      status: input.status,
      validatedAt: input.validatedAt,
      restoredAt: input.restoredAt
    });
  }

  public markStatus(filename: string, status: BackupRecordStatus, restoredAt?: string): void {
    const existing = this.repository.findByFilename(filename);

    if (!existing) {
      return;
    }

    this.repository.upsert({
      filename: existing.filename,
      sizeBytes: existing.sizeBytes,
      createdAt: existing.createdAt,
      checksum: existing.checksum,
      status,
      validatedAt: existing.validatedAt,
      restoredAt: restoredAt ?? existing.restoredAt
    });
  }

  public findBackup(filename: string): BackupRecord | undefined {
    return this.repository.findByFilename(filename);
  }

  public removeBackupFile(filePath: string): void {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  }

  public listBackups(limit = this.config.maxBackups): BackupRecord[] {
    return this.repository
      .list(limit)
      .filter((record) => fs.existsSync(path.join(this.getDirectoryPath(), record.filename)));
  }

  public countBackups(): number {
    return this.listBackups(this.config.maxBackups).length;
  }

  public applyRetention(currentFilename: string): BackupRecord[] {
    const backups = this.listBackups(500).filter((backup) => backup.filename.endsWith(".dump"));
    const keep = backups.slice(0, this.config.maxBackups);
    const removable = backups.slice(this.config.maxBackups).filter((backup) => backup.filename !== currentFilename);

    for (const backup of removable) {
      const filePath = path.join(this.getDirectoryPath(), backup.filename);
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
      this.repository.delete(backup.filename);
      this.logger.info({
        category: "retention",
        message: `Deleted old backup ${backup.filename}`,
        stage: "retention",
        details: { filename: backup.filename },
        source: "backup-storage"
      });
    }

    return keep;
  }

  public getDirectoryPath(): string {
    return path.resolve(this.config.backupsDirectory);
  }
}
