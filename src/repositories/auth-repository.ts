import type Database from "better-sqlite3";

export interface AuthFailureRecord {
  ip: string;
  failureCount: number;
  blockedUntil?: string;
}

export class AuthRepository {
  public constructor(private readonly db: Database.Database) {}

  public get(ip: string): AuthFailureRecord | undefined {
    const row = this.db
      .prepare(`
        SELECT ip, failure_count as failureCount, blocked_until as blockedUntil
        FROM auth_failures
        WHERE ip = ?
      `)
      .get(ip) as AuthFailureRecord | undefined;

    return row;
  }

  public save(record: AuthFailureRecord): void {
    this.db.prepare(`
      INSERT INTO auth_failures (ip, failure_count, blocked_until)
      VALUES (@ip, @failureCount, @blockedUntil)
      ON CONFLICT(ip) DO UPDATE SET
        failure_count = excluded.failure_count,
        blocked_until = excluded.blocked_until
    `).run({
      ...record,
      blockedUntil: record.blockedUntil ?? null
    });
  }

  public delete(ip: string): void {
    this.db.prepare("DELETE FROM auth_failures WHERE ip = ?").run(ip);
  }

  public clearExpired(nowIso: string): void {
    this.db.prepare(`
      DELETE FROM auth_failures
      WHERE blocked_until IS NOT NULL AND blocked_until <= ?
    `).run(nowIso);
  }
}
