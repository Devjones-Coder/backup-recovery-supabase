import type Database from "better-sqlite3";

import type { BackupRecord, BackupRecordStatus } from "../types/app";

interface BackupRow {
  id: number;
  filename: string;
  sizeBytes: number;
  createdAt: string;
  checksum: string | null;
  status: BackupRecordStatus;
  validatedAt: string | null;
  restoredAt: string | null;
}

export class BackupRepository {
  public constructor(private readonly db: Database.Database) {}

  public upsert(record: Omit<BackupRecord, "id">): void {
    this.db.prepare(`
      INSERT INTO backups (filename, size_bytes, created_at, checksum, status, validated_at, restored_at)
      VALUES (@filename, @sizeBytes, @createdAt, @checksum, @status, @validatedAt, @restoredAt)
      ON CONFLICT(filename) DO UPDATE SET
        size_bytes = excluded.size_bytes,
        created_at = excluded.created_at,
        checksum = excluded.checksum,
        status = excluded.status,
        validated_at = excluded.validated_at,
        restored_at = excluded.restored_at
    `).run({
      ...record,
      checksum: record.checksum ?? null,
      validatedAt: record.validatedAt ?? null,
      restoredAt: record.restoredAt ?? null
    });
  }

  public list(limit = 50): BackupRecord[] {
    const rows = this.db.prepare(`
      SELECT id, filename, size_bytes as sizeBytes, created_at as createdAt, checksum, status, validated_at as validatedAt, restored_at as restoredAt
      FROM backups
      ORDER BY created_at DESC
      LIMIT ?
    `).all(limit) as BackupRow[];

    return rows.map((row) => ({
      ...row
    }));
  }

  public findByFilename(filename: string): BackupRecord | undefined {
    const row = this.db.prepare(`
      SELECT id, filename, size_bytes as sizeBytes, created_at as createdAt, checksum, status, validated_at as validatedAt, restored_at as restoredAt
      FROM backups
      WHERE filename = ?
    `).get(filename) as BackupRow | undefined;

    return row;
  }

  public delete(filename: string): void {
    this.db.prepare("DELETE FROM backups WHERE filename = ?").run(filename);
  }
}
