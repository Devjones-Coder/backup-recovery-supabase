import type { AppConfig } from "../types/app";
import type { BackupCycleService } from "../services/backup-cycle-service";
import type { LoggerService } from "../services/logger-service";
import type { RuntimeSettingsService } from "../services/runtime-settings-service";
import type { StateService } from "../services/state-service";
import { hoursToMs } from "../utils/time";
import { alignDateToWindow } from "../utils/schedule";

export class BackupScheduler {
  private timer?: NodeJS.Timeout;

  public constructor(
    private readonly config: AppConfig,
    private readonly settingsService: RuntimeSettingsService,
    private readonly stateService: StateService,
    private readonly cycleService: BackupCycleService,
    private readonly logger: LoggerService
  ) {}

  public start(): void {
    const state = this.stateService.getState();

    if (state.backupsPaused) {
      this.logger.info({
        category: "scheduler",
        message: "Scheduler not started because backups are paused",
        stage: "start",
        source: "backup-scheduler"
      });
      return;
    }

    const nextCycleAt = state.nextCycleAt ?? this.calculateNextRun();
    this.scheduleFor(nextCycleAt);
  }

  public stop(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  public pause(): void {
    this.stop();
    this.stateService.update({
      backupsPaused: true,
      nextCycleAt: undefined
    });
  }

  public resume(): string {
    const nextCycleAt = this.calculateNextRun();
    this.stateService.update({
      backupsPaused: false,
      nextCycleAt
    });
    this.scheduleFor(nextCycleAt);
    return nextCycleAt;
  }

  public getNextCycleAt(): string | undefined {
    return this.stateService.getState().nextCycleAt;
  }

  public refreshSchedule(): string | undefined {
    const state = this.stateService.getState();

    if (state.backupsPaused) {
      return undefined;
    }

    const nextCycleAt = this.calculateNextRun();
    this.scheduleFor(nextCycleAt);
    return nextCycleAt;
  }

  private calculateNextRun(): string {
    const settings = this.settingsService.getSettings();
    const state = this.stateService.getState();
    const lastCycleAt = state.lastCycleAt ? new Date(state.lastCycleAt) : undefined;
    const baseCandidate = lastCycleAt
      ? new Date(lastCycleAt.getTime() + hoursToMs(settings.backupIntervalHours))
      : new Date(Date.now() + hoursToMs(settings.backupIntervalHours));

    return alignDateToWindow(baseCandidate, this.config.appTimezone, settings).toISOString();
  }

  private scheduleFor(nextCycleAt: string): void {
    this.stop();
    this.stateService.update({ nextCycleAt, backupsPaused: false });

    const delayMs = Math.max(new Date(nextCycleAt).getTime() - Date.now(), 0);
    this.timer = setTimeout(() => {
      void this.executeScheduledCycle();
    }, delayMs);

    this.logger.info({
      category: "scheduler",
      message: "Next backup cycle scheduled",
      stage: "schedule",
      details: { nextCycleAt, delayMs },
      source: "backup-scheduler"
    });
  }

  private async executeScheduledCycle(): Promise<void> {
    try {
      await this.cycleService.runBackupCycle("scheduled");
    } catch (error) {
      this.logger.warning({
        category: "scheduler",
        message: "Scheduled cycle execution finished with warning",
        stage: "executeScheduledCycle",
        details: {
          error: error instanceof Error ? error.message : "Unknown scheduler error"
        },
        source: "backup-scheduler"
      });
    } finally {
      if (!this.stateService.getState().backupsPaused) {
        this.scheduleFor(this.calculateNextRun());
      } else {
        this.stateService.update({ nextCycleAt: undefined });
      }
    }
  }
}
