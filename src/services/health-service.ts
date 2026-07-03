import { Client } from "pg";

import type { AppConfig, HealthStatus } from "../types/app";
import type { HealthRepository } from "../repositories/health-repository";
import type { DatabaseConnectionSettingsService } from "./database-connection-settings-service";
import type { LoggerService } from "./logger-service";
import { sanitizeErrorMessage } from "../utils/security";
import { nowIso } from "../utils/time";

export interface DatabaseProbe {
  check(connectionString: string): Promise<void>;
}

export class PostgresProbe implements DatabaseProbe {
  public async check(connectionString: string): Promise<void> {
    const client = new Client({
      connectionString
    });

    try {
      await client.connect();
      await client.query("SELECT 1;");
    } finally {
      await client.end().catch(() => undefined);
    }
  }
}

export class HealthService {
  private timer?: NodeJS.Timeout;

  public constructor(
    private readonly config: AppConfig,
    private readonly repository: HealthRepository,
    private readonly logger: LoggerService,
    private readonly connectionSettings: DatabaseConnectionSettingsService,
    private readonly probe: DatabaseProbe = new PostgresProbe()
  ) {}

  public async runCheck(target: "source" | "target"): Promise<HealthStatus> {
    const started = Date.now();
    const connectionString =
      target === "source"
        ? this.connectionSettings.getSourceDatabaseUrl()
        : this.connectionSettings.getTargetDatabaseUrl();

    try {
      await this.probe.check(connectionString);

      const status: HealthStatus = {
        target,
        status: "healthy",
        latencyMs: Date.now() - started,
        checkedAt: nowIso()
      };

      this.repository.save(status);
      return status;
    } catch (error) {
      const status: HealthStatus = {
        target,
        status: "unhealthy",
        latencyMs: Date.now() - started,
        checkedAt: nowIso(),
        error: sanitizeErrorMessage(error)
      };

      this.repository.save(status);
      this.logger.warning({
        category: "health",
        message: `Health check failed for ${target}`,
        stage: "healthCheck",
        details: { target, error: status.error },
        source: "health-service"
      });
      return status;
    }
  }

  public getStatus(target: "source" | "target"): HealthStatus {
    return this.repository.get(target);
  }

  public start(): void {
    const intervalMs = this.config.healthCheckIntervalSeconds * 1000;
    this.timer = setInterval(() => {
      void this.runCheck("source");
      void this.runCheck("target");
    }, intervalMs);
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }
}
