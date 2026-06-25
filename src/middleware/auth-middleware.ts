import type { NextFunction, Request, Response } from "express";

import type { AppConfig } from "../types/app";
import type { AuthRepository } from "../repositories/auth-repository";
import type { LoggerService } from "../services/logger-service";
import { safeTokenCompare } from "../utils/security";

export function createAuthMiddleware(
  config: AppConfig,
  authRepository: AuthRepository,
  logger: LoggerService
) {
  return function authMiddleware(req: Request, res: Response, next: NextFunction): void {
    authRepository.clearExpired(new Date().toISOString());
    const ip = req.ip || req.socket.remoteAddress || "unknown";
    const existing = authRepository.get(ip);

    if (existing?.blockedUntil && new Date(existing.blockedUntil).getTime() > Date.now()) {
      res.status(429).json({
        error: "Too many authentication failures. Try again later."
      });
      return;
    }

    const authorization = req.header("authorization");
    const token = authorization?.startsWith("Bearer ") ? authorization.slice(7) : "";

    if (token && safeTokenCompare(config.apiBearerToken, token)) {
      authRepository.delete(ip);
      next();
      return;
    }

    const failureCount = (existing?.failureCount ?? 0) + 1;
    const blockedUntil =
      failureCount >= config.maxAuthFailures
        ? new Date(Date.now() + config.authBlockHours * 60 * 60 * 1000).toISOString()
        : undefined;

    authRepository.save({
      ip,
      failureCount,
      blockedUntil
    });

    logger.warning({
      category: "auth",
      message: blockedUntil ? "IP blocked after invalid token attempts" : "Invalid bearer token",
      stage: "authenticate",
      details: { ip, failureCount, blockedUntil },
      source: "auth-middleware"
    });

    res.status(blockedUntil ? 429 : 401).json({
      error: blockedUntil
        ? "Too many authentication failures. Try again later."
        : "Invalid bearer token."
    });
  };
}
