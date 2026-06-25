import type Database from "better-sqlite3";

import type { HealthStatus } from "../types/app";

export class HealthRepository {
  public constructor(private readonly db: Database.Database) {}

  public save(status: HealthStatus): void {
    this.db.prepare(`
      INSERT INTO health_checks (target, status, latency_ms, checked_at, error)
      VALUES (@target, @status, @latencyMs, @checkedAt, @error)
      ON CONFLICT(target) DO UPDATE SET
        status = excluded.status,
        latency_ms = excluded.latency_ms,
        checked_at = excluded.checked_at,
        error = excluded.error
    `).run({
      ...status,
      latencyMs: status.latencyMs ?? null,
      checkedAt: status.checkedAt ?? null,
      error: status.error ?? null
    });
  }

  public get(target: "source" | "target"): HealthStatus {
    const row = this.db
      .prepare(`
        SELECT target, status, latency_ms as latencyMs, checked_at as checkedAt, error
        FROM health_checks WHERE target = ?
      `)
      .get(target) as HealthStatus | undefined;

    return (
      row ?? {
        target,
        status: "unknown"
      }
    );
  }
}
