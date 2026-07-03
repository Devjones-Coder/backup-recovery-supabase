import { Router } from "express";

import type { AppConfig } from "../types/app";
import type { BackupController } from "../controllers/backup-controller";
import type { DashboardController } from "../controllers/dashboard-controller";
import type { MonitoringController } from "../controllers/monitoring-controller";
import type { DashboardAuthService } from "../services/dashboard-auth-service";
import { createDashboardRouter } from "./dashboard";

export function createRouter(
  monitoringController: MonitoringController,
  backupController: BackupController,
  dashboardController: DashboardController,
  dashboardAuthService: DashboardAuthService,
  config: AppConfig
): Router {
  const router = Router();

  router.use("/dashboard", createDashboardRouter(config, dashboardController, dashboardAuthService));

  router.get("/health", (_req, res) => {
    res.json(monitoringController.getHealth());
  });

  router.get("/health/source", (_req, res) => {
    res.json(monitoringController.getSourceHealth());
  });

  router.get("/health/target", (_req, res) => {
    res.json(monitoringController.getTargetHealth());
  });

  router.get("/status", (_req, res) => {
    res.json(monitoringController.getStatus());
  });

  router.get("/logs", (req, res) => {
    res.json(monitoringController.getLogs(req.query));
  });

  router.get("/errors", (_req, res) => {
    res.json(monitoringController.getErrors());
  });

  router.get("/backups", (_req, res) => {
    res.json(monitoringController.getBackups());
  });

  router.get("/notifications", (req, res) => {
    res.json(monitoringController.getNotifications(req.query));
  });

  router.post("/backup/run", async (_req, res, next) => {
    try {
      const result = await backupController.runManualCycle();
      res.status(result.status).json(result.body);
    } catch (error) {
      next(error);
    }
  });

  router.post("/backup/pause", (_req, res) => {
    res.json(backupController.pause());
  });

  router.post("/backup/resume", (_req, res) => {
    res.json(backupController.resume());
  });

  router.post("/webhook/test", async (_req, res, next) => {
    try {
      res.json(await backupController.sendWebhookTest());
    } catch (error) {
      next(error);
    }
  });

  return router;
}
