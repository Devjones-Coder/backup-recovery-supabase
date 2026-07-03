import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { DatabaseSnapshotProvider } from "../src/services/database-snapshot-service";
import type { ProcessRunOptions, ProcessRunResult, ProcessRunner } from "../src/services/process-runner";
import type { DatabaseProbe } from "../src/services/health-service";
import type { DatabaseSnapshot } from "../src/types/backup-validation";
import type { WebhookHttpClient, WebhookRequest, WebhookResponse } from "../src/services/webhook-http-client";

export class FakeProbe implements DatabaseProbe {
  public shouldFail = false;
  public readonly checks: string[] = [];

  public async check(_connectionString: string): Promise<void> {
    this.checks.push(_connectionString);
    if (this.shouldFail) {
      throw new Error("postgres://user:secret@example.com/db failed");
    }
  }
}

type RunHandler = (options: ProcessRunOptions) => ProcessRunResult | Promise<ProcessRunResult>;

export class TestProcessRunner implements ProcessRunner {
  public readonly calls: ProcessRunOptions[] = [];
  private readonly queue: RunHandler[] = [];

  public enqueue(handler: RunHandler): void {
    this.queue.push(handler);
  }

  public async run(options: ProcessRunOptions): Promise<ProcessRunResult> {
    this.calls.push(options);
    const handler = this.queue.shift();

    if (handler) {
      return handler(options);
    }

    return this.defaultResult(options);
  }

  private defaultResult(options: ProcessRunOptions): ProcessRunResult {
    if (options.args.includes("--version")) {
      return {
        exitCode: 0,
        stdout: "PostgreSQL tool 16.0",
        stderr: "",
        timedOut: false,
        pid: 101
      };
    }

    if (options.args.includes("--format=custom")) {
      const fileIndex = options.args.indexOf("--file");
      const filePath = options.args[fileIndex + 1];
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, "SCHEMA public\nSCHEMA auth\nTABLE public.users\n");
      return {
        exitCode: 0,
        stdout: "",
        stderr: "",
        timedOut: false,
        pid: 102
      };
    }

    if (options.command.includes("pg_restore") && options.args.includes("--list")) {
      return {
        exitCode: 0,
        stdout: "SCHEMA - public\nSCHEMA - auth\nTABLE public.users\n",
        stderr: "",
        timedOut: false,
        pid: 103
      };
    }

    if (options.command.includes("pg_restore")) {
      return {
        exitCode: 0,
        stdout: "",
        stderr: "",
        timedOut: false,
        pid: 104
      };
    }

    if (options.command.includes("psql")) {
      const query = options.args.at(-1) ?? "";

      if (query.includes("SELECT 1")) {
        return {
          exitCode: 0,
          stdout: "1\n",
          stderr: "",
          timedOut: false,
          pid: 105
        };
      }

      return {
        exitCode: 0,
        stdout: "auth\npublic\n",
        stderr: "",
        timedOut: false,
        pid: 106
      };
    }

    return {
      exitCode: 0,
      stdout: "",
      stderr: "",
      timedOut: false,
      pid: 999
    };
  }
}

type WebhookHandler = (request: WebhookRequest) => WebhookResponse | Promise<WebhookResponse>;

export class TestWebhookHttpClient implements WebhookHttpClient {
  public readonly calls: WebhookRequest[] = [];
  private readonly queue: WebhookHandler[] = [];

  public enqueue(handler: WebhookHandler): void {
    this.queue.push(handler);
  }

  public async post(request: WebhookRequest): Promise<WebhookResponse> {
    this.calls.push(request);
    const handler = this.queue.shift();

    if (handler) {
      return handler(request);
    }

    return {
      status: 200,
      body: "ok"
    };
  }
}

export function createDatabaseSnapshot(overrides: Partial<DatabaseSnapshot> = {}): DatabaseSnapshot {
  return {
    capturedAt: "2026-01-01T00:00:00.000Z",
    managedSchemas: ["public", "auth"],
    schemas: ["auth", "public"],
    tables: [
      { schema: "auth", table: "users" },
      { schema: "public", table: "profiles" }
    ],
    columns: [
      {
        schema: "auth",
        table: "users",
        column: "id",
        ordinalPosition: 1,
        dataType: "uuid",
        nullable: false,
        defaultValue: "gen_random_uuid()",
        identity: null
      },
      {
        schema: "public",
        table: "profiles",
        column: "id",
        ordinalPosition: 1,
        dataType: "uuid",
        nullable: false,
        defaultValue: null,
        identity: null
      }
    ],
    views: [],
    materializedViews: [],
    indexes: [
      {
        schema: "auth",
        table: "users",
        name: "users_pkey",
        definition: "CREATE UNIQUE INDEX users_pkey ON auth.users USING btree (id)"
      },
      {
        schema: "public",
        table: "profiles",
        name: "profiles_pkey",
        definition: "CREATE UNIQUE INDEX profiles_pkey ON public.profiles USING btree (id)"
      }
    ],
    constraints: [
      {
        schema: "auth",
        table: "users",
        name: "users_pkey",
        constraintType: "primary",
        definition: "PRIMARY KEY (id)"
      },
      {
        schema: "public",
        table: "profiles",
        name: "profiles_pkey",
        constraintType: "primary",
        definition: "PRIMARY KEY (id)"
      }
    ],
    functions: [],
    triggers: [],
    policies: [],
    sequences: [],
    rowCounts: [
      { schema: "auth", table: "users", rowCount: "12" },
      { schema: "public", table: "profiles", rowCount: "12" }
    ],
    ...overrides
  };
}

export class TestSnapshotProvider implements DatabaseSnapshotProvider {
  public sourceSnapshot = createDatabaseSnapshot();
  public targetSnapshots: DatabaseSnapshot[] = [];
  public readonly resetCalls: Array<{ connectionString: string; schemas: string[] }> = [];
  public readonly snapshotCalls: Array<{ connectionString: string; schemas: string[] }> = [];

  public async snapshot(connectionString: string, schemas: string[]): Promise<DatabaseSnapshot> {
    this.snapshotCalls.push({ connectionString, schemas: [...schemas] });

    if (connectionString.includes("source_db")) {
      return structuredClone({
        ...this.sourceSnapshot,
        managedSchemas: [...schemas]
      });
    }

    const snapshot = this.targetSnapshots.shift() ?? this.sourceSnapshot;
    return structuredClone({
      ...snapshot,
      managedSchemas: [...schemas]
    });
  }

  public async resetSchemas(connectionString: string, schemas: string[]): Promise<void> {
    this.resetCalls.push({ connectionString, schemas: [...schemas] });
  }
}

export function createTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "backup-recovery-supabase-"));
}

export function removeTempDir(tempDir: string): void {
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // Windows can briefly hold temp handles after failed tests; best-effort cleanup is enough here.
  }
}

export function setBaseEnv(tempDir: string): void {
  process.env.PORT = "3000";
  process.env.API_BEARER_TOKEN = "test-token";
  process.env.BACKUP_INTERVAL_HOURS = "6";
  process.env.SOURCE_DATABASE_URL = "postgres://source-user:source-pass@localhost:5432/source_db";
  process.env.TARGET_DATABASE_URL = "postgres://target-user:target-pass@localhost:5432/target_db";
  process.env.MANAGED_SCHEMAS = "public,auth";
  process.env.BACKUP_WINDOW_START = "";
  process.env.BACKUP_WINDOW_END = "";
  process.env.BACKUPS_DIRECTORY = path.join(tempDir, "backups");
  process.env.MAX_BACKUPS = "50";
  process.env.MAX_LOG_RECORDS = "100";
  process.env.APP_TIMEZONE = "America/Fortaleza";
  process.env.HEALTH_CHECK_INTERVAL_SECONDS = "60";
  process.env.MAX_AUTH_FAILURES = "10";
  process.env.AUTH_BLOCK_HOURS = "24";
  process.env.WEBHOOK_TIMEOUT_SECONDS = "15";
  process.env.WEBHOOK_MAX_ATTEMPTS = "3";
  process.env.WEBHOOK_RETRY_DELAY_SECONDS = "1";
  process.env.WEBHOOK_NOTIFY_SUCCESS = "false";
  process.env.DUMP_TIMEOUT_MINUTES = "30";
  process.env.RESTORE_TIMEOUT_MINUTES = "30";
  process.env.VALIDATION_TIMEOUT_SECONDS = "60";
  process.env.PROCESS_KILL_GRACE_SECONDS = "5";
  process.env.MAX_ATTEMPTS_PER_CYCLE = "2";
  process.env.RETRY_DELAY_SECONDS = "1";
  process.env.RESET_MANAGED_SCHEMAS_BEFORE_RESTORE = "true";
  process.env.SCHEMA_CORRECTION_MAX_PASSES = "1";
  process.env.RESTORE_PRESERVE_OWNERSHIP = "false";
  process.env.RESTORE_PRESERVE_PRIVILEGES = "true";
  process.env.TRUST_PROXY = "false";
  process.env.DASHBOARD_PASSWORD = "d74108520963";
  process.env.DASHBOARD_SESSION_TTL_HOURS = "12";
  process.env.PG_DUMP_PATH = "pg_dump";
  process.env.PG_RESTORE_PATH = "pg_restore";
  process.env.PSQL_PATH = "psql";
  process.env.SQLITE_PATH = path.join(tempDir, "app.db");
  process.env.NODE_ENV = "test";
  process.env.APP_VERSION = "1.0.0-test";
}
