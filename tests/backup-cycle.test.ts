import fs from "node:fs";
import path from "node:path";

import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/app";
import {
  createDatabaseSnapshot,
  createTempDir,
  FakeProbe,
  removeTempDir,
  setBaseEnv,
  TestProcessRunner,
  TestSnapshotProvider,
  TestWebhookHttpClient
} from "./helpers";

describe("backup cycle", () => {
  let tempDir = "";

  beforeEach(() => {
    tempDir = createTempDir();
    setBaseEnv(tempDir);
  });

  afterEach(() => {
    removeTempDir(tempDir);
  });

  function createTestApp(
    runner: TestProcessRunner,
    webhookClient = new TestWebhookHttpClient(),
    snapshotProvider = new TestSnapshotProvider()
  ) {
    return createApp({
      probe: new FakeProbe(),
      processRunner: runner,
      snapshotProvider,
      webhookHttpClient: webhookClient,
      wait: async () => undefined
    });
  }

  it("executes a successful dump, restore and backup listing flow", async () => {
    const runner = new TestProcessRunner();
    const snapshotProvider = new TestSnapshotProvider();
    const { app, db } = createTestApp(runner, new TestWebhookHttpClient(), snapshotProvider);

    const runResponse = await request(app)
      .post("/backup/run")
      .set("Authorization", "Bearer test-token");

    const statusResponse = await request(app)
      .get("/status")
      .set("Authorization", "Bearer test-token");

    const backupsResponse = await request(app)
      .get("/backups")
      .set("Authorization", "Bearer test-token");

    expect(runResponse.status).toBe(202);
    expect(runResponse.body.cycleId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    );
    expect(statusResponse.body.cycleId).toBe(runResponse.body.cycleId);
    expect(statusResponse.body.lastCycleResult).toBe("success");
    expect(statusResponse.body.lastDumpFilename).toMatch(/^\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}\.dump$/);
    expect(statusResponse.body.lastDumpChecksum).toBeTruthy();
    expect(backupsResponse.body).toHaveLength(1);
    expect(backupsResponse.body[0].name).toMatch(/^\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}\.dump$/);
    expect(JSON.stringify(backupsResponse.body)).not.toContain(path.resolve(tempDir));
    expect(snapshotProvider.resetCalls).toHaveLength(1);
    const manifestPath = path.join(tempDir, "backups", `${backupsResponse.body[0].name.replace(/\.dump$/, "")}.manifest.json`);
    expect(fs.existsSync(manifestPath)).toBe(true);
    db.close();
  });

  it("retries when the first attempt fails and the second succeeds", async () => {
    const runner = new TestProcessRunner();
    runner.enqueue(() => ({
      exitCode: 1,
      stdout: "",
      stderr: "temporary dump failure",
      timedOut: false
    }));

    const { db, services } = createTestApp(runner);

    await services.cycleService.runBackupCycle("manual");

    const state = services.stateService.getState();
    expect(state.lastCycleResult).toBe("success");
    expect(state.currentAttempt).toBe(2);
    expect(state.cycleId).toBeTruthy();
    db.close();
  });

  it("fails after two unsuccessful attempts", async () => {
    const runner = new TestProcessRunner();
    runner.enqueue(() => ({
      exitCode: 1,
      stdout: "",
      stderr: "first failure",
      timedOut: false
    }));
    runner.enqueue(() => ({
      exitCode: 1,
      stdout: "",
      stderr: "second failure",
      timedOut: false
    }));

    const { db, services } = createTestApp(runner);

    await expect(services.cycleService.runBackupCycle("manual")).rejects.toThrow(/second failure/);
    expect(services.stateService.getState().lastCycleResult).toBe("failed");
    db.close();
  });

  it("removes a partial file when pg_dump times out", async () => {
    const runner = new TestProcessRunner();
    runner.enqueue((options) => {
      const filePath = options.args[options.args.indexOf("--file") + 1];
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, "partial");
      return {
        exitCode: 1,
        stdout: "",
        stderr: "timed out",
        timedOut: true
      };
    });
    runner.enqueue((options) => {
      const filePath = options.args[options.args.indexOf("--file") + 1];
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, "partial");
      return {
        exitCode: 1,
        stdout: "",
        stderr: "timed out again",
        timedOut: true
      };
    });

    const { db, services } = createTestApp(runner);

    await expect(services.cycleService.runBackupCycle("manual")).rejects.toThrow(/timed out/);

    const backupDir = path.join(tempDir, "backups");
    const files = fs.existsSync(backupDir) ? fs.readdirSync(backupDir) : [];
    expect(files).toHaveLength(0);
    db.close();
  });

  it("fails on empty dump files", async () => {
    const runner = new TestProcessRunner();
    for (let index = 0; index < 2; index += 1) {
      runner.enqueue((options) => {
        const filePath = options.args[options.args.indexOf("--file") + 1];
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.writeFileSync(filePath, "");
        return {
          exitCode: 0,
          stdout: "",
          stderr: "",
          timedOut: false
        };
      });
    }

    const { db, services } = createTestApp(runner);

    await expect(services.cycleService.runBackupCycle("manual")).rejects.toThrow(/empty/);
    db.close();
  });

  it("fails when pg_restore --list returns an error", async () => {
    const runner = new TestProcessRunner();
    for (let index = 0; index < 2; index += 1) {
      runner.enqueue((options) => {
        const filePath = options.args[options.args.indexOf("--file") + 1];
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.writeFileSync(filePath, "content");
        return {
          exitCode: 0,
          stdout: "",
          stderr: "",
          timedOut: false
        };
      });
      runner.enqueue(() => ({
        exitCode: 1,
        stdout: "",
        stderr: index === 0 ? "corrupted dump" : "corrupted dump again",
        timedOut: false
      }));
    }

    const { db, services } = createTestApp(runner);

    await expect(services.cycleService.runBackupCycle("manual")).rejects.toThrow(/corrupted dump again/);
    db.close();
  });

  it("fails when the dump does not contain required schemas", async () => {
    const runner = new TestProcessRunner();
    for (let index = 0; index < 2; index += 1) {
      runner.enqueue((options) => {
        const filePath = options.args[options.args.indexOf("--file") + 1];
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.writeFileSync(filePath, "content");
        return {
          exitCode: 0,
          stdout: "",
          stderr: "",
          timedOut: false
        };
      });
      runner.enqueue(() => ({
        exitCode: 0,
        stdout: "SCHEMA - public\n",
        stderr: "",
        timedOut: false
      }));
    }

    const { db, services } = createTestApp(runner);

    await expect(services.cycleService.runBackupCycle("manual")).rejects.toThrow(/auth/);
    db.close();
  });

  it("marks a validated dump when restore fails", async () => {
    const runner = new TestProcessRunner();
    for (let index = 0; index < 2; index += 1) {
      runner.enqueue((options) => {
        const filePath = options.args[options.args.indexOf("--file") + 1];
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.writeFileSync(filePath, "SCHEMA public\nSCHEMA auth\n");
        return {
          exitCode: 0,
          stdout: "",
          stderr: "",
          timedOut: false
        };
      });
      runner.enqueue(() => ({
        exitCode: 0,
        stdout: "SCHEMA - public\nSCHEMA - auth\n",
        stderr: "",
        timedOut: false
      }));
      runner.enqueue(() => ({
        exitCode: 1,
        stdout: "",
        stderr: index === 0 ? "restore failed" : "restore failed again",
        timedOut: false
      }));
    }

    const { db, services } = createTestApp(runner);

    await expect(services.cycleService.runBackupCycle("manual")).rejects.toThrow(/restore failed again/);
    const backups = services.backupStorage.listBackups(10);
    expect(backups.some((backup) => backup.status === "restore_failed")).toBe(true);
    db.close();
  });

  it("runs an automatic corrective restore when the first target snapshot drifts", async () => {
    const runner = new TestProcessRunner();
    const snapshotProvider = new TestSnapshotProvider();
    snapshotProvider.targetSnapshots.push(
      createDatabaseSnapshot({
        rowCounts: [
          { schema: "auth", table: "users", rowCount: "12" },
          { schema: "public", table: "profiles", rowCount: "11" }
        ]
      }),
      createDatabaseSnapshot()
    );

    const { db, services } = createTestApp(runner, new TestWebhookHttpClient(), snapshotProvider);

    await expect(services.cycleService.runBackupCycle("manual")).resolves.toMatchObject({
      status: "success"
    });
    expect(snapshotProvider.resetCalls).toHaveLength(2);
    expect(
      runner.calls.filter((call) => call.command.includes("pg_restore") && !call.args.includes("--list"))
    ).toHaveLength(2);
    db.close();
  });

  it("fails when target validation still drifts after the corrective pass", async () => {
    process.env.MAX_ATTEMPTS_PER_CYCLE = "1";
    const runner = new TestProcessRunner();
    const snapshotProvider = new TestSnapshotProvider();
    const driftedSnapshot = createDatabaseSnapshot({
      rowCounts: [
        { schema: "auth", table: "users", rowCount: "10" },
        { schema: "public", table: "profiles", rowCount: "9" }
      ]
    });
    snapshotProvider.targetSnapshots.push(driftedSnapshot, driftedSnapshot);

    const { db, services } = createTestApp(runner, new TestWebhookHttpClient(), snapshotProvider);

    await expect(services.cycleService.runBackupCycle("manual")).rejects.toThrow(/drift/);
    expect(snapshotProvider.resetCalls).toHaveLength(2);
    db.close();
  });

  it("applies retention and ignores unknown files", async () => {
    const runner = new TestProcessRunner();
    const { db, services } = createTestApp(runner);

    fs.mkdirSync(path.join(tempDir, "backups"), { recursive: true });
    fs.writeFileSync(path.join(tempDir, "backups", "notes.txt"), "keep me");

    for (let index = 0; index < 50; index += 1) {
      const filename = `2026-01-01-00-00-${String(index).padStart(2, "0")}.dump`;
      fs.writeFileSync(path.join(tempDir, "backups", filename), "old backup");
      services.backupStorage.registerManagedBackup({
        filename,
        sizeBytes: 10,
        checksum: `checksum-${index}`,
        status: "restored",
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
        validatedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
        restoredAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString()
      });
    }

    await services.cycleService.runBackupCycle("manual");

    const backups = services.backupStorage.listBackups(100);
    expect(backups).toHaveLength(50);
    expect(fs.existsSync(path.join(tempDir, "backups", "notes.txt"))).toBe(true);
    db.close();
  });
});
