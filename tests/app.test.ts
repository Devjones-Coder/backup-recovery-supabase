import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/app";
import { loadConfig } from "../src/config/env";
import type { DatabaseProbe } from "../src/services/health-service";

class FakeProbe implements DatabaseProbe {
  public shouldFail = false;

  public async check(): Promise<void> {
    if (this.shouldFail) {
      throw new Error("postgres://user:secret@example.com/db failed");
    }
  }
}

function setBaseEnv(): void {
  process.env.PORT = "3000";
  process.env.API_BEARER_TOKEN = "test-token";
  process.env.BACKUP_INTERVAL_HOURS = "6";
  process.env.SOURCE_DATABASE_URL = "postgres://source";
  process.env.TARGET_DATABASE_URL = "postgres://target";
  process.env.BACKUPS_DIRECTORY = "./backups";
  process.env.MAX_BACKUPS = "50";
  process.env.MAX_LOG_RECORDS = "100";
  process.env.HEALTH_CHECK_INTERVAL_SECONDS = "60";
  process.env.MAX_AUTH_FAILURES = "10";
  process.env.AUTH_BLOCK_HOURS = "24";
  process.env.WEBHOOK_TIMEOUT_SECONDS = "15";
  process.env.DUMP_TIMEOUT_MINUTES = "30";
  process.env.MAX_ATTEMPTS_PER_CYCLE = "2";
  process.env.RETRY_DELAY_SECONDS = "30";
  process.env.TRUST_PROXY = "false";
  process.env.SQLITE_PATH = ":memory:";
  process.env.NODE_ENV = "test";
  process.env.APP_VERSION = "1.0.0-test";
}

describe("application", () => {
  beforeEach(() => {
    setBaseEnv();
  });

  it("allows public health endpoint", async () => {
    const { app, db } = createApp();

    const response = await request(app).get("/health");

    expect(response.status).toBe(200);
    expect(response.body.status).toBe("ok");
    db.close();
  });

  it("requires valid authentication for protected routes", async () => {
    const { app, db } = createApp();

    const invalidResponse = await request(app).get("/status");
    expect(invalidResponse.status).toBe(401);

    const validResponse = await request(app)
      .get("/status")
      .set("Authorization", "Bearer test-token");

    expect(validResponse.status).toBe(200);
    db.close();
  });

  it("blocks IP after 10 invalid attempts", async () => {
    const { app, db } = createApp();

    for (let index = 0; index < 10; index += 1) {
      await request(app).get("/status").set("Authorization", "Bearer wrong");
    }

    const blockedResponse = await request(app).get("/status");

    expect(blockedResponse.status).toBe(429);
    db.close();
  });

  it("expires block after the configured period", async () => {
    process.env.AUTH_BLOCK_HOURS = "0";
    const { app, db } = createApp();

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
    const { app, db } = createApp();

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
    db.close();
  });

  it("returns conflict when a cycle is already running", async () => {
    const { app, db, services } = createApp();
    services.stateService.update({ cycleRunning: true });

    const response = await request(app)
      .post("/backup/run")
      .set("Authorization", "Bearer test-token");

    expect(response.status).toBe(409);
    db.close();
  });

  it("keeps only the latest 100 logs", async () => {
    const { app, db, services } = createApp();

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
    const healthyApp = createApp({ probe });
    await healthyApp.services.healthService.runCheck("source");

    const healthyResponse = await request(healthyApp.app)
      .get("/health/source")
      .set("Authorization", "Bearer test-token");

    expect(healthyResponse.body.status).toBe("healthy");
    healthyApp.db.close();

    probe.shouldFail = true;
    const failingApp = createApp({ probe });
    await failingApp.services.healthService.runCheck("target");

    const failingResponse = await request(failingApp.app)
      .get("/health/target")
      .set("Authorization", "Bearer test-token");

    expect(failingResponse.body.status).toBe("unhealthy");
    expect(failingResponse.body.error).not.toContain("secret");
    failingApp.db.close();
  });

  it("validates required environment variables", () => {
    setBaseEnv();
    delete process.env.API_BEARER_TOKEN;

    expect(() => loadConfig(process.env)).toThrow(/API_BEARER_TOKEN/);
  });

  it("recovers interrupted cycles on startup", async () => {
    const firstApp = createApp();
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
});
