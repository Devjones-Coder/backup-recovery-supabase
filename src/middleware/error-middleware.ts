import type { NextFunction, Request, Response } from "express";

import type { AppConfig } from "../types/app";
import type { LoggerService } from "../services/logger-service";
import { sanitizeErrorMessage } from "../utils/security";

export function createErrorMiddleware(config: AppConfig, logger: LoggerService) {
  return function errorMiddleware(
    error: unknown,
    _req: Request,
    res: Response,
    _next: NextFunction
  ): void {
    const message = sanitizeErrorMessage(error);
    const statusCode = message === "Webhook URL is not configured" ? 400 : 500;

    logger.error({
      category: "api",
      message,
      stage: "request",
      source: "error-middleware"
    });

    res.status(statusCode).json({
      error: statusCode === 400 ? message : "Internal server error",
      details: config.nodeEnv === "production" ? undefined : message
    });
  };
}
