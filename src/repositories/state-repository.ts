import type Database from "better-sqlite3";

import type { PersistedState } from "../types/app";

const DEFAULT_STATE: PersistedState = {
  backupsPaused: false,
  cycleRunning: false
};

export class StateRepository {
  public constructor(private readonly db: Database.Database) {}

  public getState(): PersistedState {
    const rows = this.db
      .prepare("SELECT key, value FROM app_state")
      .all() as Array<{ key: string; value: string }>;

    if (rows.length === 0) {
      this.saveState(DEFAULT_STATE);
      return { ...DEFAULT_STATE };
    }

    const state = { ...DEFAULT_STATE } as PersistedState;

    for (const row of rows) {
      state[row.key as keyof PersistedState] = JSON.parse(row.value) as never;
    }

    return state;
  }

  public saveState(state: PersistedState): void {
    const insert = this.db.prepare(`
      INSERT INTO app_state (key, value)
      VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `);

    const transaction = this.db.transaction((input: PersistedState) => {
      for (const [key, value] of Object.entries(input)) {
        if (value !== undefined) {
          insert.run(key, JSON.stringify(value));
        } else {
          this.db.prepare("DELETE FROM app_state WHERE key = ?").run(key);
        }
      }
    });

    transaction(state);
  }
}
