import type { LogRepository } from "../repositories/log-repository";
import type { AppLogRecord, LogLevel } from "../types/app";
import { maskSensitiveText } from "../utils/security";
import { nowIso } from "../utils/time";

interface LogInput {
  level: LogLevel;
  category: string;
  message: string;
  stage: string;
  details?: Record<string, unknown>;
  durationMs?: number;
  source: string;
}

export class LoggerService {
  public constructor(private readonly repository: LogRepository) {}

  public info(input: Omit<LogInput, "level">): AppLogRecord {
    return this.write({ ...input, level: "info" });
  }

  public warning(input: Omit<LogInput, "level">): AppLogRecord {
    return this.write({ ...input, level: "warning" });
  }

  public error(input: Omit<LogInput, "level">): AppLogRecord {
    return this.write({ ...input, level: "error" });
  }

  public list(params?: { level?: LogLevel; category?: string; limit?: number }): AppLogRecord[] {
    return this.repository.list(params);
  }

  private write(input: LogInput): AppLogRecord {
    const sanitizedDetails = input.details
      ? (JSON.parse(maskSensitiveText(JSON.stringify(input.details))) as Record<string, unknown>)
      : undefined;

    const record = this.repository.insert({
      timestamp: nowIso(),
      level: input.level,
      category: input.category,
      message: maskSensitiveText(input.message),
      stage: input.stage,
      details: sanitizedDetails,
      durationMs: input.durationMs,
      source: input.source
    });

    const summary = [
      `[${record.level.toUpperCase()}]`,
      record.category,
      record.stage,
      "-",
      record.message
    ].join(" ");

    if (record.details) {
      console.log(summary, JSON.stringify(record.details));
    } else {
      console.log(summary);
    }

    return record;
  }
}
