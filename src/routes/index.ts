import { Router } from "express";

import type { BackupController } from "../controllers/backup-controller";
import type { MonitoringController } from "../controllers/monitoring-controller";

export function createRouter(
  monitoringController: MonitoringController,
  backupController: BackupController
): Router {
  const router = Router();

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

  return router;
}
