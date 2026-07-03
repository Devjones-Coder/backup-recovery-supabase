import os from "node:os";
import crypto from "node:crypto";

import type { AppConfig, CycleExecutionResult, HealthStatus, NotificationEvent, NotificationRecord } from "../types/app";
import type { NotificationRepository } from "../repositories/notification-repository";
import type { LoggerService } from "./logger-service";
import type { WebhookHttpClient } from "./webhook-http-client";
import { sanitizeErrorMessage } from "../utils/security";
import { nowIso, secondsToMs } from "../utils/time";
import { truncateOutput } from "../utils/process-errors";

type WaitFunction = (ms: number) => Promise<void>;

export interface FailureNotificationInput {
  cycleId: string;
  stage: string;
  attempt: number;
  maxAttempts: number;
  errorCode: string;
  message: string;
  durationMs: number;
  sourceStatus: HealthStatus["status"];
  targetStatus: HealthStatus["status"];
}

export class NotificationService {
  public constructor(
    private readonly config: AppConfig,
    private readonly repository: NotificationRepository,
    private readonly logger: LoggerService,
    private readonly httpClient: WebhookHttpClient,
    private readonly wait: WaitFunction = async (ms) =>
      new Promise((resolve) => setTimeout(resolve, ms))
  ) {}

  public isConfigured(): boolean {
    return Boolean(this.config.webhookUrl);
  }

  public getLastDelivery(): NotificationRecord | undefined {
    return this.repository.getLastDelivery();
  }

  public listNotifications(filter: {
    event?: NotificationEvent;
    delivered?: boolean;
    cycleId?: string;
    limit?: number;
  }): NotificationRecord[] {
    return this.repository.list(filter);
  }

  public async notifyFailure(input: FailureNotificationInput): Promise<void> {
    await this.deliver({
      cycleId: input.cycleId,
      event: "backup_cycle_failed",
      payload: {
        event: "backup_cycle_failed",
        timestamp: nowIso(),
        cycleId: input.cycleId,
        stage: input.stage,
        attempt: input.attempt,
        maxAttempts: input.maxAttempts,
        errorCode: input.errorCode,
        message: sanitizeErrorMessage(input.message),
        durationMs: input.durationMs,
        sourceStatus: input.sourceStatus,
        targetStatus: input.targetStatus,
        hostname: os.hostname(),
        application: "backup-recovery-supabase"
      }
    });
  }

  public async notifySuccess(input: CycleExecutionResult): Promise<void> {
    if (!this.config.webhookNotifySuccess) {
      return;
    }

    await this.deliver({
      cycleId: input.cycleId,
      event: "backup_cycle_succeeded",
      payload: {
        event: "backup_cycle_succeeded",
        timestamp: nowIso(),
        cycleId: input.cycleId,
        backupFile: input.filename,
        backupSize: input.sizeBytes,
        checksum: input.checksum,
        dumpDurationMs: input.dumpDurationMs,
        restoreDurationMs: input.restoreDurationMs,
        totalDurationMs: input.durationMs,
        backupCount: input.backupCount
      }
    });
  }

  public async sendTestNotification(): Promise<void> {
    const cycleId = crypto.randomUUID();
    await this.deliver({
      cycleId,
      event: "webhook_test",
      payload: {
        event: "webhook_test",
        timestamp: nowIso(),
        cycleId,
        message: "Webhook test notification"
      }
    });
  }

  private async deliver(input: {
    cycleId: string;
    event: NotificationEvent;
    payload: Record<string, unknown>;
  }): Promise<void> {
    if (!this.config.webhookUrl) {
      if (input.event === "webhook_test") {
        throw new Error("Webhook URL is not configured");
      }
      return;
    }

    const existing = this.repository.find(input.cycleId, input.event);
    if (existing?.delivered) {
      return;
    }

    let lastHttpStatus: number | undefined;
    let lastError: string | undefined;
    for (let attempt = 1; attempt <= this.config.webhookMaxAttempts; attempt += 1) {
      this.logger.info({
        category: "webhook_attempt",
        message: `Webhook attempt ${attempt} for ${input.event}`,
        stage: "webhook",
        details: { cycleId: input.cycleId, event: input.event, attempt },
        source: "notification-service"
      });

      try {
        const response = await this.httpClient.post({
          url: this.config.webhookUrl,
          headers: {
            "Content-Type": "application/json",
            "User-Agent": "backup-recovery-supabase",
            ...(this.config.webhookSecret
              ? { "X-Webhook-Secret": this.config.webhookSecret }
              : {})
          },
          body: JSON.stringify(input.payload),
          timeoutMs: this.config.webhookTimeoutSeconds * 1000
        });

        lastHttpStatus = response.status;
        if (response.status >= 200 && response.status < 300) {
          this.repository.upsert({
            cycleId: input.cycleId,
            event: input.event,
            timestamp: nowIso(),
            delivered: true,
            attemptCount: attempt,
            lastHttpStatus: response.status,
            lastError: undefined
          });

          this.logger.info({
            category: "webhook_success",
            message: `Webhook delivered for ${input.event}`,
            stage: "webhook",
            details: {
              cycleId: input.cycleId,
              event: input.event,
              attempt,
              status: response.status
            },
            source: "notification-service"
          });
          return;
        }

        lastError = `Webhook returned HTTP ${response.status}: ${truncateOutput(sanitizeErrorMessage(response.body), 500)}`;
      } catch (error) {
        lastError = sanitizeErrorMessage(error);
      }

      this.logger.warning({
        category: "webhook_failure",
        message: `Webhook attempt failed for ${input.event}`,
        stage: "webhook",
        details: {
          cycleId: input.cycleId,
          event: input.event,
          attempt,
          lastHttpStatus,
          lastError
        },
        source: "notification-service"
      });

      if (attempt < this.config.webhookMaxAttempts) {
        await this.wait(secondsToMs(this.config.webhookRetryDelaySeconds));
      }
    }

    this.repository.upsert({
      cycleId: input.cycleId,
      event: input.event,
      timestamp: nowIso(),
      delivered: false,
      attemptCount: this.config.webhookMaxAttempts,
      lastHttpStatus,
      lastError
    });

    if (input.event === "webhook_test") {
      throw new Error(lastError ?? "Webhook delivery failed");
    }
  }
}
