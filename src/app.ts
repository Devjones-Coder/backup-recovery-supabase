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
import { StateRepository } from "./repositories/state-repository";
import { createRouter } from "./routes";
import { BackupScheduler } from "./scheduler/backup-scheduler";
import { BackupController } from "./controllers/backup-controller";
import { MonitoringController } from "./controllers/monitoring-controller";
import { BackupStorageService } from "./services/backup-storage-service";
import { BackupCycleService } from "./services/backup-cycle-service";
import { HealthService, type DatabaseProbe } from "./services/health-service";
import { LoggerService } from "./services/logger-service";
import { PostgresBackupService } from "./services/postgres-backup-service";
import type { ProcessRunner } from "./services/process-runner";
import { SpawnProcessRunner } from "./services/process-runner";
import { PreflightService } from "./services/preflight-service";
import { StateService } from "./services/state-service";

export interface AppServicesOverrides {
  probe?: DatabaseProbe;
  processRunner?: ProcessRunner;
  wait?: (ms: number) => Promise<void>;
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
  const backupStorage = new BackupStorageService(config, backupRepository, logger);
  const processRunner = overrides.processRunner ?? new SpawnProcessRunner();
  const postgresBackup = new PostgresBackupService(config, processRunner, logger);
  const healthService = new HealthService(config, healthRepository, logger, overrides.probe);
  const preflightService = new PreflightService(config, backupStorage, postgresBackup, logger);

  const cycleService = new BackupCycleService(
    config,
    stateService,
    logger,
    healthService,
    backupStorage,
    postgresBackup,
    overrides.wait
  );
  const scheduler = new BackupScheduler(config, stateService, cycleService, logger);

  cycleService.recoverInterruptedCycle();

  const monitoringController = new MonitoringController(
    config,
    stateService,
    backupStorage,
    healthService,
    logger,
    scheduler,
    Date.now()
  );
  const backupController = new BackupController(cycleService, scheduler);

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
    if (req.path === "/health") {
      next();
      return;
    }

    authMiddleware(req, res, next);
  });

  app.use(createRouter(monitoringController, backupController));
  app.use(createErrorMiddleware(config, logger));

  return {
    app,
    config,
    db,
    services: {
      scheduler,
      backupStorage,
      postgresBackup,
      preflightService,
      healthService,
      cycleService,
      stateService,
      logger
    }
  };
}
