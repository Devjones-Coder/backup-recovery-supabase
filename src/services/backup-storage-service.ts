import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

import type { AppConfig, BackupRecord, BackupRecordStatus } from "../types/app";
import type { BackupManifest } from "../types/backup-validation";
import type { BackupRepository } from "../repositories/backup-repository";
import type { LoggerService } from "./logger-service";
import type { RuntimeSettingsService } from "./runtime-settings-service";
import { formatTimestampForFilename } from "../utils/timezone";
import { nowIso } from "../utils/time";

export class BackupStorageService {
  public constructor(
    private readonly config: AppConfig,
    private readonly repository: BackupRepository,
    private readonly logger: LoggerService,
    private readonly settingsService: RuntimeSettingsService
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
    const filename = path.basename(filePath);

    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }

    const manifestPath = this.getManifestPath(filename);
    if (fs.existsSync(manifestPath)) {
      fs.unlinkSync(manifestPath);
    }
  }

  public listBackups(limit = this.settingsService.getSettings().maxBackups): BackupRecord[] {
    return this.repository
      .list(limit)
      .filter((record) => fs.existsSync(path.join(this.getDirectoryPath(), record.filename)));
  }

  public writeManifest(filename: string, manifest: BackupManifest): string {
    const manifestPath = this.getManifestPath(filename);
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    return manifestPath;
  }

  public getManifestPath(filename: string): string {
    const stem = filename.endsWith(".dump") ? filename.slice(0, -5) : filename;
    return path.join(this.getDirectoryPath(), `${stem}.manifest.json`);
  }

  public readManifest(filename: string): BackupManifest | undefined {
    const manifestPath = this.getManifestPath(filename);
    if (!fs.existsSync(manifestPath)) {
      return undefined;
    }

    return JSON.parse(fs.readFileSync(manifestPath, "utf8")) as BackupManifest;
  }

  public getAverageDurations(limit = 20): { dumpDurationMs?: number; restoreDurationMs?: number } {
    const manifests = this.listBackups(limit)
      .map((backup) => this.readManifest(backup.filename))
      .filter((manifest): manifest is BackupManifest => Boolean(manifest));

    const dumpDurations = manifests
      .map((manifest) => manifest.dumpDurationMs)
      .filter((value): value is number => typeof value === "number");
    const restoreDurations = manifests
      .map((manifest) => manifest.restoreDurationMs)
      .filter((value): value is number => typeof value === "number");

    return {
      dumpDurationMs: dumpDurations.length > 0 ? Math.round(dumpDurations.reduce((sum, value) => sum + value, 0) / dumpDurations.length) : undefined,
      restoreDurationMs:
        restoreDurations.length > 0
          ? Math.round(restoreDurations.reduce((sum, value) => sum + value, 0) / restoreDurations.length)
          : undefined
    };
  }

  public countBackups(): number {
    return this.listBackups(this.settingsService.getSettings().maxBackups).length;
  }

  public applyRetention(currentFilename = ""): BackupRecord[] {
    const settings = this.settingsService.getSettings();
    const backups = this.listBackups(500).filter((backup) => backup.filename.endsWith(".dump"));
    const keep = backups.slice(0, settings.maxBackups);
    const removable = backups.slice(settings.maxBackups).filter((backup) => backup.filename !== currentFilename);

    for (const backup of removable) {
      const filePath = path.join(this.getDirectoryPath(), backup.filename);
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
      const manifestPath = this.getManifestPath(backup.filename);
      if (fs.existsSync(manifestPath)) {
        fs.unlinkSync(manifestPath);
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
