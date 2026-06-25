import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { ProcessRunOptions, ProcessRunResult, ProcessRunner } from "../src/services/process-runner";
import type { DatabaseProbe } from "../src/services/health-service";

export class FakeProbe implements DatabaseProbe {
  public shouldFail = false;

  public async check(): Promise<void> {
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
        timedOut: false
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
        timedOut: false
      };
    }

    if (options.command.includes("pg_restore") && options.args.includes("--list")) {
      return {
        exitCode: 0,
        stdout: "SCHEMA - public\nSCHEMA - auth\nTABLE public.users\n",
        stderr: "",
        timedOut: false
      };
    }

    if (options.command.includes("pg_restore")) {
      return {
        exitCode: 0,
        stdout: "",
        stderr: "",
        timedOut: false
      };
    }

    if (options.command.includes("psql")) {
      const query = options.args.at(-1) ?? "";

      if (query.includes("SELECT 1")) {
        return {
          exitCode: 0,
          stdout: "1\n",
          stderr: "",
          timedOut: false
        };
      }

      return {
        exitCode: 0,
        stdout: "auth\npublic\n",
        stderr: "",
        timedOut: false
      };
    }

    return {
      exitCode: 0,
      stdout: "",
      stderr: "",
      timedOut: false
    };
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
  process.env.BACKUPS_DIRECTORY = path.join(tempDir, "backups");
  process.env.MAX_BACKUPS = "50";
  process.env.MAX_LOG_RECORDS = "100";
  process.env.APP_TIMEZONE = "America/Fortaleza";
  process.env.HEALTH_CHECK_INTERVAL_SECONDS = "60";
  process.env.MAX_AUTH_FAILURES = "10";
  process.env.AUTH_BLOCK_HOURS = "24";
  process.env.WEBHOOK_TIMEOUT_SECONDS = "15";
  process.env.DUMP_TIMEOUT_MINUTES = "30";
  process.env.MAX_ATTEMPTS_PER_CYCLE = "2";
  process.env.RETRY_DELAY_SECONDS = "1";
  process.env.TRUST_PROXY = "false";
  process.env.PG_DUMP_PATH = "pg_dump";
  process.env.PG_RESTORE_PATH = "pg_restore";
  process.env.PSQL_PATH = "psql";
  process.env.SQLITE_PATH = path.join(tempDir, "app.db");
  process.env.NODE_ENV = "test";
  process.env.APP_VERSION = "1.0.0-test";
}
