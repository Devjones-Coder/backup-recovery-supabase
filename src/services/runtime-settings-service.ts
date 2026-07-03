import { z } from "zod";

import type { AppConfig, RuntimeSettings } from "../types/app";
import type { RuntimeSettingsRepository } from "../repositories/runtime-settings-repository";

const timeWindowSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

const updateSettingsSchema = z
  .object({
    backupIntervalHours: z.coerce.number().positive().max(24 * 30).optional(),
    maxBackups: z.coerce.number().int().positive().max(1000).optional(),
    backupWindowStart: timeWindowSchema.optional().nullable(),
    backupWindowEnd: timeWindowSchema.optional().nullable(),
    sourceDatabaseUrl: z.string().min(1).optional(),
    targetDatabaseUrl: z.string().min(1).optional()
  })
  .superRefine((value, ctx) => {
    const normalizedStart = value.backupWindowStart ?? undefined;
    const normalizedEnd = value.backupWindowEnd ?? undefined;

    if ((normalizedStart && !normalizedEnd) || (!normalizedStart && normalizedEnd)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "backupWindowStart and backupWindowEnd must be set together",
        path: normalizedStart ? ["backupWindowEnd"] : ["backupWindowStart"]
      });
    }
  });

export class RuntimeSettingsService {
  private readonly defaults: RuntimeSettings;

  public constructor(
    private readonly config: AppConfig,
    private readonly repository: RuntimeSettingsRepository
  ) {
    this.defaults = {
      backupIntervalHours: config.backupIntervalHours,
      maxBackups: config.maxBackups,
      backupWindowStart: config.backupWindowStart,
      backupWindowEnd: config.backupWindowEnd,
      sourceDatabaseUrl: config.sourceDatabaseUrl,
      targetDatabaseUrl: config.targetDatabaseUrl
    };
  }

  public getSettings(): RuntimeSettings {
    return {
      ...this.defaults,
      ...this.repository.getSettings()
    };
  }

  public updateSettings(input: unknown): RuntimeSettings {
    const parsed = updateSettingsSchema.parse(input);
    const normalized: Partial<RuntimeSettings> = {};

    if (Object.prototype.hasOwnProperty.call(parsed, "backupIntervalHours")) {
      normalized.backupIntervalHours = parsed.backupIntervalHours;
    }

    if (Object.prototype.hasOwnProperty.call(parsed, "maxBackups")) {
      normalized.maxBackups = parsed.maxBackups;
    }

    if (Object.prototype.hasOwnProperty.call(parsed, "backupWindowStart")) {
      normalized.backupWindowStart = parsed.backupWindowStart ?? undefined;
    }

    if (Object.prototype.hasOwnProperty.call(parsed, "backupWindowEnd")) {
      normalized.backupWindowEnd = parsed.backupWindowEnd ?? undefined;
    }

    if (Object.prototype.hasOwnProperty.call(parsed, "sourceDatabaseUrl")) {
      normalized.sourceDatabaseUrl = parsed.sourceDatabaseUrl;
    }

    if (Object.prototype.hasOwnProperty.call(parsed, "targetDatabaseUrl")) {
      normalized.targetDatabaseUrl = parsed.targetDatabaseUrl;
    }

    this.repository.saveSettings(normalized);
    return this.getSettings();
  }
}
