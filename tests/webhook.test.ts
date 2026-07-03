import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/app";
import {
  createTempDir,
  FakeProbe,
  removeTempDir,
  setBaseEnv,
  TestProcessRunner,
  TestSnapshotProvider,
  TestWebhookHttpClient
} from "./helpers";

describe("webhook notifications", () => {
  let tempDir = "";

  beforeEach(() => {
    tempDir = createTempDir();
    setBaseEnv(tempDir);
    process.env.WEBHOOK_URL = "https://example.test/webhook";
  });

  afterEach(() => {
    removeTempDir(tempDir);
  });

  function createTestApp(
    webhookClient = new TestWebhookHttpClient(),
    processRunner = new TestProcessRunner(),
    snapshotProvider = new TestSnapshotProvider()
  ) {
    return createApp({
      probe: new FakeProbe(),
      processRunner,
      snapshotProvider,
      webhookHttpClient: webhookClient,
      wait: async () => undefined
    });
  }

  it("does nothing when webhook is disabled", async () => {
    delete process.env.WEBHOOK_URL;
    const webhookClient = new TestWebhookHttpClient();
    const { db, services } = createTestApp(webhookClient);

    await services.notificationService.notifyFailure({
      cycleId: "11111111-1111-4111-8111-111111111111",
      stage: "dump",
      attempt: 2,
      maxAttempts: 2,
      errorCode: "DUMP_FAILED",
      message: "failure",
      durationMs: 100,
      sourceStatus: "healthy",
      targetStatus: "healthy"
    });

    expect(webhookClient.calls).toHaveLength(0);
    expect(services.notificationService.getLastDelivery()).toBeUndefined();
    db.close();
  });

  it("sends failure webhook successfully with HTTP 200", async () => {
    const webhookClient = new TestWebhookHttpClient();
    const { db, services } = createTestApp(webhookClient);

    await services.notificationService.notifyFailure({
      cycleId: "22222222-2222-4222-8222-222222222222",
      stage: "dump",
      attempt: 2,
      maxAttempts: 2,
      errorCode: "DUMP_TIMEOUT",
      message: "postgres://user:secret@example/db failure",
      durationMs: 100,
      sourceStatus: "healthy",
      targetStatus: "healthy"
    });

    expect(webhookClient.calls).toHaveLength(1);
    expect(webhookClient.calls[0].headers["X-Webhook-Secret"]).toBeUndefined();
    expect(webhookClient.calls[0].body).not.toContain("secret");
    expect(services.notificationService.getLastDelivery()?.delivered).toBe(true);
    db.close();
  });

  it("retries webhook after HTTP 500 and succeeds on the second attempt", async () => {
    const webhookClient = new TestWebhookHttpClient();
    webhookClient.enqueue(async () => ({ status: 500, body: "server error" }));
    webhookClient.enqueue(async () => ({ status: 200, body: "ok" }));

    const { db, services } = createTestApp(webhookClient);

    await services.notificationService.notifyFailure({
      cycleId: "33333333-3333-4333-8333-333333333333",
      stage: "restore",
      attempt: 2,
      maxAttempts: 2,
      errorCode: "RESTORE_FAILED",
      message: "restore failure",
      durationMs: 100,
      sourceStatus: "healthy",
      targetStatus: "healthy"
    });

    expect(webhookClient.calls).toHaveLength(2);
    expect(services.notificationService.getLastDelivery()?.attemptCount).toBe(2);
    db.close();
  });

  it("stores failed delivery after all webhook attempts fail", async () => {
    const webhookClient = new TestWebhookHttpClient();
    webhookClient.enqueue(async () => ({ status: 500, body: "server error 1" }));
    webhookClient.enqueue(async () => ({ status: 500, body: "server error 2" }));
    webhookClient.enqueue(async () => ({ status: 500, body: "server error 3" }));

    const { db, services } = createTestApp(webhookClient);

    await services.notificationService.notifyFailure({
      cycleId: "44444444-4444-4444-8444-444444444444",
      stage: "target_validation",
      attempt: 2,
      maxAttempts: 2,
      errorCode: "TARGET_VALIDATION_FAILED",
      message: "validation failure",
      durationMs: 100,
      sourceStatus: "healthy",
      targetStatus: "healthy"
    });

    const last = services.notificationService.getLastDelivery();
    expect(webhookClient.calls).toHaveLength(3);
    expect(last?.delivered).toBe(false);
    expect(last?.lastHttpStatus).toBe(500);
    db.close();
  });

  it("does not send duplicate webhook for the same cycle failure after restart", async () => {
    const webhookClient = new TestWebhookHttpClient();
    const firstApp = createTestApp(webhookClient);

    await firstApp.services.notificationService.notifyFailure({
      cycleId: "55555555-5555-4555-8555-555555555555",
      stage: "dump_validation",
      attempt: 2,
      maxAttempts: 2,
      errorCode: "DUMP_VALIDATION_FAILED",
      message: "validation failure",
      durationMs: 100,
      sourceStatus: "healthy",
      targetStatus: "healthy"
    });
    firstApp.db.close();

    const secondWebhookClient = new TestWebhookHttpClient();
    const secondApp = createTestApp(secondWebhookClient);

    await secondApp.services.notificationService.notifyFailure({
      cycleId: "55555555-5555-4555-8555-555555555555",
      stage: "dump_validation",
      attempt: 2,
      maxAttempts: 2,
      errorCode: "DUMP_VALIDATION_FAILED",
      message: "validation failure",
      durationMs: 100,
      sourceStatus: "healthy",
      targetStatus: "healthy"
    });

    expect(secondWebhookClient.calls).toHaveLength(0);
    secondApp.db.close();
  });

  it("does not notify on the first dump failure when a retry still exists", async () => {
    const webhookClient = new TestWebhookHttpClient();
    const processRunner = new TestProcessRunner();
    processRunner.enqueue(async () => ({
      exitCode: 1,
      stdout: "",
      stderr: "first failure",
      timedOut: false,
      pid: 5001
    }));

    const { db, services } = createTestApp(webhookClient, processRunner);
    await services.cycleService.runBackupCycle("manual");

    expect(webhookClient.calls).toHaveLength(0);
    db.close();
  });

  it("notifies after the second dump failure", async () => {
    const webhookClient = new TestWebhookHttpClient();
    const processRunner = new TestProcessRunner();
    processRunner.enqueue(async () => ({
      exitCode: 1,
      stdout: "",
      stderr: "first failure",
      timedOut: false,
      pid: 5001
    }));
    processRunner.enqueue(async () => ({
      exitCode: 1,
      stdout: "",
      stderr: "second failure",
      timedOut: false,
      pid: 5002
    }));

    const { db, services } = createTestApp(webhookClient, processRunner);
    await expect(services.cycleService.runBackupCycle("manual")).rejects.toThrow();

    expect(webhookClient.calls).toHaveLength(1);
    expect(webhookClient.calls[0].body).toContain("\"event\":\"backup_cycle_failed\"");
    db.close();
  });

  it("sends success webhook only when explicitly enabled", async () => {
    process.env.WEBHOOK_NOTIFY_SUCCESS = "true";
    const webhookClient = new TestWebhookHttpClient();
    const { db, services } = createTestApp(webhookClient);

    await services.cycleService.runBackupCycle("manual");

    expect(webhookClient.calls).toHaveLength(1);
    expect(webhookClient.calls[0].body).toContain("\"event\":\"backup_cycle_succeeded\"");
    db.close();
  });

  it("supports POST /webhook/test and GET /notifications", async () => {
    const webhookClient = new TestWebhookHttpClient();
    const { app, db } = createTestApp(webhookClient);

    const testResponse = await request(app)
      .post("/webhook/test")
      .set("Authorization", "Bearer test-token");

    const notificationsResponse = await request(app)
      .get("/notifications?event=webhook_test&delivered=true")
      .set("Authorization", "Bearer test-token");

    expect(testResponse.status).toBe(200);
    expect(notificationsResponse.status).toBe(200);
    expect(notificationsResponse.body).toHaveLength(1);
    expect(notificationsResponse.body[0].event).toBe("webhook_test");
    db.close();
  });

  it("returns 400 for POST /webhook/test when webhook is not configured", async () => {
    delete process.env.WEBHOOK_URL;
    const { app, db } = createTestApp();

    const response = await request(app)
      .post("/webhook/test")
      .set("Authorization", "Bearer test-token");

    expect(response.status).toBe(400);
    db.close();
  });
});
