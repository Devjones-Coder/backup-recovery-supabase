import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createApp } from "../src/app";
import { loadConfig } from "../src/config/env";
import {
  createTempDir,
  FakeProbe,
  removeTempDir,
  setBaseEnv,
  TestProcessRunner
} from "./helpers";

describe("application", () => {
  let tempDir = "";

  beforeEach(() => {
    tempDir = createTempDir();
    setBaseEnv(tempDir);
  });

  afterEach(() => {
    vi.useRealTimers();
    removeTempDir(tempDir);
  });

  it("allows public health endpoint", async () => {
    const { app, db } = createApp({
      probe: new FakeProbe(),
      processRunner: new TestProcessRunner()
    });

    const response = await request(app).get("/health");

    expect(response.status).toBe(200);
    expect(response.body.status).toBe("ok");
    db.close();
  });

  it("requires valid authentication for protected routes", async () => {
    const { app, db } = createApp({
      probe: new FakeProbe(),
      processRunner: new TestProcessRunner()
    });

    const invalidResponse = await request(app).get("/status");
    expect(invalidResponse.status).toBe(401);

    const validResponse = await request(app)
      .get("/status")
      .set("Authorization", "Bearer test-token");

    expect(validResponse.status).toBe(200);
    db.close();
  });

  it("blocks IP after 10 invalid attempts", async () => {
    const { app, db } = createApp({
      probe: new FakeProbe(),
      processRunner: new TestProcessRunner()
    });

    for (let index = 0; index < 10; index += 1) {
      await request(app).get("/status").set("Authorization", "Bearer wrong");
    }

    const blockedResponse = await request(app).get("/status");

    expect(blockedResponse.status).toBe(429);
    db.close();
  });

  it("expires block after the configured period", async () => {
    process.env.AUTH_BLOCK_HOURS = "0";
    const { app, db } = createApp({
      probe: new FakeProbe(),
      processRunner: new TestProcessRunner()
    });

    for (let index = 0; index < 10; index += 1) {
      await request(app).get("/status").set("Authorization", "Bearer wrong");
    }

    const response = await request(app)
      .get("/status")
      .set("Authorization", "Bearer test-token");

    expect(response.status).toBe(200);
    db.close();
  });

  it("pauses and resumes backup scheduling", async () => {
    const { app, db, services } = createApp({
      probe: new FakeProbe(),
      processRunner: new TestProcessRunner()
    });

    const pauseResponse = await request(app)
      .post("/backup/pause")
      .set("Authorization", "Bearer test-token");

    const statusWhilePaused = await request(app)
      .get("/status")
      .set("Authorization", "Bearer test-token");

    const resumeResponse = await request(app)
      .post("/backup/resume")
      .set("Authorization", "Bearer test-token");

    expect(pauseResponse.status).toBe(200);
    expect(statusWhilePaused.body.mode).toBe("paused");
    expect(resumeResponse.body.nextCycleAt).toBeTruthy();
    services.scheduler.stop();
    db.close();
  });

  it("returns conflict when a cycle is already running", async () => {
    const { app, db, services } = createApp({
      probe: new FakeProbe(),
      processRunner: new TestProcessRunner()
    });
    services.stateService.update({ cycleRunning: true });

    const response = await request(app)
      .post("/backup/run")
      .set("Authorization", "Bearer test-token");

    expect(response.status).toBe(409);
    db.close();
  });

  it("keeps only the latest 100 logs", async () => {
    const { app, db, services } = createApp({
      probe: new FakeProbe(),
      processRunner: new TestProcessRunner()
    });

    for (let index = 0; index < 120; index += 1) {
      services.logger.info({
        category: "test",
        message: `log-${index}`,
        stage: "spec",
        source: "tests"
      });
    }

    const response = await request(app)
      .get("/logs?limit=100")
      .set("Authorization", "Bearer test-token");

    expect(response.body).toHaveLength(100);
    expect(response.body.at(-1).message).toBe("log-20");
    db.close();
  });

  it("records healthy and failing health checks", async () => {
    const probe = new FakeProbe();
    const healthyApp = createApp({
      probe,
      processRunner: new TestProcessRunner()
    });
    await healthyApp.services.healthService.runCheck("source");

    const healthyResponse = await request(healthyApp.app)
      .get("/health/source")
      .set("Authorization", "Bearer test-token");

    expect(healthyResponse.body.status).toBe("healthy");
    healthyApp.db.close();

    probe.shouldFail = true;
    const failingApp = createApp({
      probe,
      processRunner: new TestProcessRunner()
    });
    await failingApp.services.healthService.runCheck("target");

    const failingResponse = await request(failingApp.app)
      .get("/health/target")
      .set("Authorization", "Bearer test-token");

    expect(failingResponse.body.status).toBe("unhealthy");
    expect(failingResponse.body.error).not.toContain("secret");
    failingApp.db.close();
  });

  it("validates required environment variables", () => {
    delete process.env.API_BEARER_TOKEN;
    expect(() => loadConfig(process.env)).toThrow(/API_BEARER_TOKEN/);
  });

  it("recovers interrupted cycles on startup", async () => {
    const firstApp = createApp({
      probe: new FakeProbe(),
      processRunner: new TestProcessRunner()
    });
    firstApp.services.stateService.update({
      cycleRunning: true,
      activeCycleStartedAt: new Date().toISOString()
    });
    firstApp.services.cycleService.recoverInterruptedCycle();

    const response = await request(firstApp.app)
      .get("/status")
      .set("Authorization", "Bearer test-token");

    expect(response.body.lastCycleResult).toBe("interrupted");
    expect(response.body.cycleRunning).toBe(false);
    firstApp.db.close();
  });

  it("verifies configurable binary paths during preflight", async () => {
    process.env.PG_DUMP_PATH = "custom-pg-dump";
    process.env.PG_RESTORE_PATH = "custom-pg-restore";
    process.env.PSQL_PATH = "custom-psql";
    const runner = new TestProcessRunner();
    const { db, services } = createApp({
      probe: new FakeProbe(),
      processRunner: runner
    });

    await services.preflightService.run();

    expect(runner.calls.map((call) => call.command)).toEqual([
      "custom-pg-dump",
      "custom-pg-restore",
      "custom-psql"
    ]);
    db.close();
  });

  it("serves the dashboard login without bearer auth and protects dashboard APIs with session auth", async () => {
    const { app, db } = createApp({
      probe: new FakeProbe(),
      processRunner: new TestProcessRunner()
    });

    const loginPage = await request(app).get("/dashboard/login");
    const summaryWithoutSession = await request(app).get("/dashboard/api/summary");
    const wrongLogin = await request(app).post("/dashboard/api/login").send({ password: "errada" });

    expect(loginPage.status).toBe(200);
    expect(loginPage.text).toContain("Entrar no painel");
    expect(summaryWithoutSession.status).toBe(401);
    expect(wrongLogin.status).toBe(401);
    db.close();
  });

  it("authenticates the dashboard and persists scheduler settings inside the allowed window", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-03T03:30:00.000Z"));

    const probe = new FakeProbe();
    const { app, db, services } = createApp({
      probe,
      processRunner: new TestProcessRunner()
    });

    const loginResponse = await request(app).post("/dashboard/api/login").send({
      password: "d74108520963"
    });

    const cookie = loginResponse.headers["set-cookie"]?.[0];
    expect(loginResponse.status).toBe(200);
    expect(cookie).toContain("dashboard_session=");

    const settingsResponse = await request(app)
      .put("/dashboard/api/settings")
      .set("Cookie", cookie)
      .send({
        backupIntervalHours: 6,
        maxBackups: 12,
        sourceDatabaseUrl: "postgres://source-new-user:source-new-pass@db.example.com:5432/source_runtime",
        targetDatabaseUrl: "postgres://target-new-user:target-new-pass@db.example.com:5432/target_runtime",
        backupWindowStart: "07:00",
        backupWindowEnd: "18:00"
      });

    expect(settingsResponse.status).toBe(200);
    expect(settingsResponse.body.settings.backupIntervalHours).toBe(6);
    expect(settingsResponse.body.settings.maxBackups).toBe(12);
    expect(settingsResponse.body.settings.sourceDatabaseUrl).toContain("source_runtime");
    expect(settingsResponse.body.settings.targetDatabaseUrl).toContain("target_runtime");
    expect(settingsResponse.body.settings.backupWindowStart).toBe("07:00");
    expect(settingsResponse.body.settings.backupWindowEnd).toBe("18:00");
    expect(settingsResponse.body.nextCycleAt).toBe("2026-07-03T10:00:00.000Z");
    expect(services.runtimeSettingsService.getSettings().maxBackups).toBe(12);
    expect(services.runtimeSettingsService.getSettings().sourceDatabaseUrl).toContain("source_runtime");
    expect(services.runtimeSettingsService.getSettings().targetDatabaseUrl).toContain("target_runtime");

    await services.healthService.runCheck("source");
    await services.healthService.runCheck("target");
    expect(probe.checks.at(-2)).toContain("source_runtime");
    expect(probe.checks.at(-1)).toContain("target_runtime");

    const summaryResponse = await request(app)
      .get("/dashboard/api/summary")
      .set("Cookie", cookie);

    expect(summaryResponse.status).toBe(200);
    expect(summaryResponse.body.settings.maxBackups).toBe(12);
    expect(summaryResponse.body.status.nextCycleAt).toBe("2026-07-03T10:00:00.000Z");
    services.scheduler.stop();
    db.close();
  });
});
