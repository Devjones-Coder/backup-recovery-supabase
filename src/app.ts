import express from "express";
import helmet from "helmet";

import { loadConfig } from "./config/env";
import { createSqliteConnection } from "./database/sqlite";
import { createAuthMiddleware } from "./middleware/auth-middleware";
import { createErrorMiddleware } from "./middleware/error-middleware";
import { AuthRepository } from "./repositories/auth-repository";
import { BackupRepository } from "./repositories/backup-repository";
import { HealthRepository } from "./repositories/health-repository";
import { LogRepository } from "./repositories/log-repository";
import { NotificationRepository } from "./repositories/notification-repository";
import { RuntimeSettingsRepository } from "./repositories/runtime-settings-repository";
import { StateRepository } from "./repositories/state-repository";
import { createRouter } from "./routes";
import { BackupScheduler } from "./scheduler/backup-scheduler";
import { BackupController } from "./controllers/backup-controller";
import { DashboardController } from "./controllers/dashboard-controller";
import { MonitoringController } from "./controllers/monitoring-controller";
import { BackupStorageService } from "./services/backup-storage-service";
import { BackupCycleService } from "./services/backup-cycle-service";
import { DatabaseConnectionSettingsService } from "./services/database-connection-settings-service";
import { DashboardAuthService } from "./services/dashboard-auth-service";
import { DatabaseSnapshotService, type DatabaseSnapshotProvider } from "./services/database-snapshot-service";
import { HealthService, type DatabaseProbe } from "./services/health-service";
import { LoggerService } from "./services/logger-service";
import { NotificationService } from "./services/notification-service";
import { PostgresBackupService } from "./services/postgres-backup-service";
import type { ProcessRunner } from "./services/process-runner";
import { SpawnProcessRunner } from "./services/process-runner";
import { PreflightService } from "./services/preflight-service";
import { RuntimeSettingsService } from "./services/runtime-settings-service";
import { StateService } from "./services/state-service";
import type { WebhookHttpClient } from "./services/webhook-http-client";
import { FetchWebhookHttpClient } from "./services/webhook-http-client";

export interface AppServicesOverrides {
  probe?: DatabaseProbe;
  processRunner?: ProcessRunner;
  snapshotProvider?: DatabaseSnapshotProvider;
  wait?: (ms: number) => Promise<void>;
  webhookHttpClient?: WebhookHttpClient;
}

export function createApp(overrides: AppServicesOverrides = {}) {
  const config = loadConfig();
  const db = createSqliteConnection(config.sqlitePath);
  const stateRepository = new StateRepository(db);
  const stateService = new StateService(stateRepository);
  const logRepository = new LogRepository(db, config.maxLogRecords);
  const logger = new LoggerService(logRepository);
  const healthRepository = new HealthRepository(db);
  const authRepository = new AuthRepository(db);
  const backupRepository = new BackupRepository(db);
  const notificationRepository = new NotificationRepository(db);
  const runtimeSettingsRepository = new RuntimeSettingsRepository(db);
  const runtimeSettingsService = new RuntimeSettingsService(config, runtimeSettingsRepository);
  const connectionSettingsService = new DatabaseConnectionSettingsService(runtimeSettingsService);
  const backupStorage = new BackupStorageService(config, backupRepository, logger, runtimeSettingsService);
  const processRunner = overrides.processRunner ?? new SpawnProcessRunner();
  const postgresBackup = new PostgresBackupService(config, connectionSettingsService, processRunner, logger);
  const snapshotService = new DatabaseSnapshotService(config, logger, connectionSettingsService, overrides.snapshotProvider);
  const healthService = new HealthService(config, healthRepository, logger, connectionSettingsService, overrides.probe);
  const webhookHttpClient = overrides.webhookHttpClient ?? new FetchWebhookHttpClient();
  const notificationService = new NotificationService(
    config,
    notificationRepository,
    logger,
    webhookHttpClient,
    overrides.wait
  );
  const preflightService = new PreflightService(config, backupStorage, postgresBackup, logger);
  const dashboardAuth = new DashboardAuthService(config);

  const cycleService = new BackupCycleService(
    config,
    stateService,
    logger,
    healthService,
    backupStorage,
    postgresBackup,
    snapshotService,
    notificationService,
    overrides.wait
  );
  const scheduler = new BackupScheduler(config, runtimeSettingsService, stateService, cycleService, logger);

  cycleService.recoverInterruptedCycle();

  const monitoringController = new MonitoringController(
    config,
    stateService,
    backupStorage,
    healthService,
    notificationService,
    logger,
    runtimeSettingsService,
    scheduler,
    Date.now()
  );
  const backupController = new BackupController(cycleService, scheduler, notificationService);
  const dashboardController = new DashboardController(
    runtimeSettingsService,
    backupStorage,
    scheduler,
    monitoringController,
    backupController,
    logger
  );

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", config.trustProxy);
  app.use(helmet());
  app.use(express.json({ limit: "16kb" }));
  app.get("/health", (_req, res) => {
    res.json(monitoringController.getHealth());
  });

  const authMiddleware = createAuthMiddleware(config, authRepository, logger);

  app.use((req, res, next) => {
    if (req.path === "/health" || req.path.startsWith("/dashboard")) {
      next();
      return;
    }

    authMiddleware(req, res, next);
  });

  app.use(createRouter(monitoringController, backupController, dashboardController, dashboardAuth, config));
  app.use(createErrorMiddleware(config, logger));

  return {
    app,
    config,
    db,
    services: {
      scheduler,
      backupStorage,
      postgresBackup,
      snapshotService,
      preflightService,
      healthService,
      notificationService,
      runtimeSettingsService,
      connectionSettingsService,
      dashboardAuth,
      dashboardController,
      cycleService,
      stateService,
      logger
    }
  };
}
