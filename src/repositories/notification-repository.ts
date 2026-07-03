import type Database from "better-sqlite3";

import type { NotificationEvent, NotificationRecord } from "../types/app";

export interface NotificationFilter {
  event?: NotificationEvent;
  delivered?: boolean;
  cycleId?: string;
  limit?: number;
}

export class NotificationRepository {
  public constructor(private readonly db: Database.Database) {}

  public upsert(record: Omit<NotificationRecord, "id">): void {
    const existing = this.find(record.cycleId, record.event);

    if (existing) {
      this.db.prepare(`
        UPDATE notifications
        SET timestamp = @timestamp,
            delivered = @delivered,
            attempt_count = @attemptCount,
            last_http_status = @lastHttpStatus,
            last_error = @lastError
        WHERE cycle_id = @cycleId AND event = @event
      `).run({
        ...record,
        delivered: record.delivered ? 1 : 0,
        lastHttpStatus: record.lastHttpStatus ?? null,
        lastError: record.lastError ?? null
      });
      return;
    }

    this.db.prepare(`
      INSERT INTO notifications (cycle_id, event, timestamp, delivered, attempt_count, last_http_status, last_error)
      VALUES (@cycleId, @event, @timestamp, @delivered, @attemptCount, @lastHttpStatus, @lastError)
    `).run({
      ...record,
      delivered: record.delivered ? 1 : 0,
      lastHttpStatus: record.lastHttpStatus ?? null,
      lastError: record.lastError ?? null
    });
  }

  public find(cycleId: string, event: NotificationEvent): NotificationRecord | undefined {
    const row = this.db.prepare(`
      SELECT id, cycle_id as cycleId, event, timestamp, delivered, attempt_count as attemptCount, last_http_status as lastHttpStatus, last_error as lastError
      FROM notifications
      WHERE cycle_id = ? AND event = ?
      LIMIT 1
    `).get(cycleId, event) as
      | (Omit<NotificationRecord, "delivered"> & { delivered: number })
      | undefined;

    return row
      ? {
          ...row,
          delivered: Boolean(row.delivered)
        }
      : undefined;
  }

  public list(filter: NotificationFilter = {}): NotificationRecord[] {
    const conditions: string[] = [];
    const params: Record<string, unknown> = {
      limit: Math.min(filter.limit ?? 100, 100)
    };

    if (filter.event) {
      conditions.push("event = @event");
      params.event = filter.event;
    }

    if (filter.delivered !== undefined) {
      conditions.push("delivered = @delivered");
      params.delivered = filter.delivered ? 1 : 0;
    }

    if (filter.cycleId) {
      conditions.push("cycle_id = @cycleId");
      params.cycleId = filter.cycleId;
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const rows = this.db.prepare(`
      SELECT id, cycle_id as cycleId, event, timestamp, delivered, attempt_count as attemptCount, last_http_status as lastHttpStatus, last_error as lastError
      FROM notifications
      ${where}
      ORDER BY id DESC
      LIMIT @limit
    `).all(params) as Array<Omit<NotificationRecord, "delivered"> & { delivered: number }>;

    return rows.map((row) => ({
      ...row,
      delivered: Boolean(row.delivered)
    }));
  }

  public getLastDelivery(): NotificationRecord | undefined {
    const row = this.db.prepare(`
      SELECT id, cycle_id as cycleId, event, timestamp, delivered, attempt_count as attemptCount, last_http_status as lastHttpStatus, last_error as lastError
      FROM notifications
      ORDER BY id DESC
      LIMIT 1
    `).get() as (Omit<NotificationRecord, "delivered"> & { delivered: number }) | undefined;

    return row
      ? {
          ...row,
          delivered: Boolean(row.delivered)
        }
      : undefined;
  }
}
