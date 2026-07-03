import path from "node:path";

import express, { Router } from "express";
import type { AppConfig } from "../types/app";
import type { DashboardController } from "../controllers/dashboard-controller";
import type { DashboardAuthService } from "../services/dashboard-auth-service";

const dashboardPublicDir = path.resolve(process.cwd(), "public", "dashboard");

function sendDashboardShell(res: express.Response): void {
  res.sendFile(path.join(dashboardPublicDir, "index.html"));
}

export function createDashboardRouter(
  config: AppConfig,
  controller: DashboardController,
  authService: DashboardAuthService
): Router {
  const router = Router();

  router.use("/assets", express.static(dashboardPublicDir));

  router.get("/login", (req, res) => {
    if (authService.isAuthenticated(req.header("cookie"))) {
      res.redirect("/dashboard");
      return;
    }

    res.sendFile(path.join(dashboardPublicDir, "login.html"));
  });

  router.post("/api/login", (req, res) => {
    const password = typeof req.body?.password === "string" ? req.body.password : "";

    if (!authService.verifyPassword(password)) {
      res.status(401).json({ error: "Senha invalida." });
      return;
    }

    res.setHeader("Set-Cookie", authService.createSessionCookie());
    res.json({
      authenticated: true,
      sessionTtlHours: config.dashboardSessionTtlHours
    });
  });

  router.use((req, res, next) => {
    if (authService.isAuthenticated(req.header("cookie"))) {
      next();
      return;
    }

    if (req.path.startsWith("/api/")) {
      res.status(401).json({ error: "Dashboard authentication required." });
      return;
    }

    res.redirect("/dashboard/login");
  });

  router.post("/api/logout", (_req, res) => {
    res.setHeader("Set-Cookie", authService.clearSessionCookie());
    res.json({ authenticated: false });
  });

  router.get("/api/summary", (_req, res) => {
    res.json(controller.getSummary());
  });

  router.get("/api/settings", (_req, res) => {
    res.json(controller.getSettings());
  });

  router.put("/api/settings", (req, res) => {
    res.json(controller.updateSettings(req.body));
  });

  router.get("/api/logs", (req, res) => {
    res.json(controller.getLogs(req.query));
  });

  router.get("/api/backups", (_req, res) => {
    res.json(controller.getBackups());
  });

  router.post("/api/backup/run", async (_req, res, next) => {
    try {
      const result = await controller.runManualBackup();
      res.status(result.status).json(result.body);
    } catch (error) {
      next(error);
    }
  });

  router.post("/api/backup/pause", (_req, res) => {
    res.json(controller.pauseBackups());
  });

  router.post("/api/backup/resume", (_req, res) => {
    res.json(controller.resumeBackups());
  });

  router.get("/", (_req, res) => {
    sendDashboardShell(res);
  });

  router.get("/settings", (_req, res) => {
    sendDashboardShell(res);
  });

  router.get("/logs", (_req, res) => {
    sendDashboardShell(res);
  });

  return router;
}
