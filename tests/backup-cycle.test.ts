import fs from "node:fs";
import path from "node:path";

import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/app";
import {
  createTempDir,
  FakeProbe,
  removeTempDir,
  setBaseEnv,
  TestProcessRunner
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

  function createTestApp(runner: TestProcessRunner) {
    return createApp({
      probe: new FakeProbe(),
      processRunner: runner,
      wait: async () => undefined
    });
  }

  it("executes a successful dump, restore and backup listing flow", async () => {
    const runner = new TestProcessRunner();
    const { app, db } = createTestApp(runner);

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
    expect(statusResponse.body.lastCycleResult).toBe("success");
    expect(statusResponse.body.lastDumpFilename).toMatch(/\.dump$/);
    expect(statusResponse.body.lastDumpChecksum).toBeTruthy();
    expect(backupsResponse.body).toHaveLength(1);
    expect(backupsResponse.body[0].name).toMatch(/\.dump$/);
    expect(JSON.stringify(backupsResponse.body)).not.toContain(path.resolve(tempDir));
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

  it("fails when final target validation fails", async () => {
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
        exitCode: 0,
        stdout: "",
        stderr: "",
        timedOut: false
      }));
      runner.enqueue(() => ({
        exitCode: 0,
        stdout: "1\n",
        stderr: "",
        timedOut: false
      }));
      runner.enqueue(() => ({
        exitCode: 0,
        stdout: "public\n",
        stderr: "",
        timedOut: false
      }));
    }

    const { db, services } = createTestApp(runner);

    await expect(services.cycleService.runBackupCycle("manual")).rejects.toThrow(/required schemas/);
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
