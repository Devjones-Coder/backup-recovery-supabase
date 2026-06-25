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

    logger.error({
      category: "api",
      message,
      stage: "request",
      source: "error-middleware"
    });

    res.status(500).json({
      error: "Internal server error",
      details: config.nodeEnv === "production" ? undefined : message
    });
  };
}
