import type Database from "better-sqlite3";

import type { RuntimeSettings } from "../types/app";

export class RuntimeSettingsRepository {
  public constructor(private readonly db: Database.Database) {}

  public getSettings(): Partial<RuntimeSettings> {
    const rows = this.db
      .prepare("SELECT key, value FROM runtime_settings")
      .all() as Array<{ key: string; value: string }>;

    const settings: Partial<RuntimeSettings> = {};

    for (const row of rows) {
      settings[row.key as keyof RuntimeSettings] = JSON.parse(row.value) as never;
    }

    return settings;
  }

  public saveSettings(settings: Partial<RuntimeSettings>): void {
    const insert = this.db.prepare(`
      INSERT INTO runtime_settings (key, value)
      VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `);

    const transaction = this.db.transaction((input: Partial<RuntimeSettings>) => {
      for (const [key, value] of Object.entries(input)) {
        if (value !== undefined) {
          insert.run(key, JSON.stringify(value));
        } else {
          this.db.prepare("DELETE FROM runtime_settings WHERE key = ?").run(key);
        }
      }
    });

    transaction(settings);
  }
}
