import type Database from "better-sqlite3";

import type { AppLogRecord, LogLevel } from "../types/app";

export interface LogFilter {
  level?: LogLevel;
  category?: string;
  limit?: number;
}

export class LogRepository {
  public constructor(
    private readonly db: Database.Database,
    private readonly maxRecords: number
  ) {}

  public insert(
    input: Omit<AppLogRecord, "id">
  ): AppLogRecord {
    const result = this.db
      .prepare(`
        INSERT INTO logs (timestamp, level, category, message, stage, details, duration_ms, source)
        VALUES (@timestamp, @level, @category, @message, @stage, @details, @durationMs, @source)
      `)
      .run({
        ...input,
        details: input.details ? JSON.stringify(input.details) : null,
        durationMs: input.durationMs ?? null
      });

    this.trim();

    return {
      id: Number(result.lastInsertRowid),
      ...input
    };
  }

  public list(filter: LogFilter = {}): AppLogRecord[] {
    const conditions: string[] = [];
    const params: Record<string, unknown> = {
      limit: Math.min(filter.limit ?? this.maxRecords, this.maxRecords)
    };

    if (filter.level) {
      conditions.push("level = @level");
      params.level = filter.level;
    }

    if (filter.category) {
      conditions.push("category = @category");
      params.category = filter.category;
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const rows = this.db
      .prepare(
        `SELECT id, timestamp, level, category, message, stage, details, duration_ms as durationMs, source
         FROM logs
         ${where}
         ORDER BY id DESC
         LIMIT @limit`
      )
      .all(params) as Array<{
        id: number;
        timestamp: string;
        level: LogLevel;
        category: string;
        message: string;
        stage: string;
        details: string | null;
        durationMs: number | null;
        source: string;
      }>;

    return rows.map((row) => ({
      ...row,
      details: row.details ? (JSON.parse(row.details) as Record<string, unknown>) : null
    }));
  }

  private trim(): void {
    this.db.prepare(
      `
      DELETE FROM logs
      WHERE id NOT IN (
        SELECT id FROM logs ORDER BY id DESC LIMIT ?
      )
      `
    ).run(this.maxRecords);
  }
}
