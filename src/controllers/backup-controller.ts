import type { BackupScheduler } from "../scheduler/backup-scheduler";
import {
  BackupConflictError,
  BackupCycleService,
  BackupPausedError
} from "../services/backup-cycle-service";

export class BackupController {
  public constructor(
    private readonly cycleService: BackupCycleService,
    private readonly scheduler: BackupScheduler
  ) {}

  public async runManualCycle() {
    try {
      await this.cycleService.runBackupCycle("manual");
      return {
        status: 202,
        body: { message: "Backup cycle executed." }
      };
    } catch (error) {
      if (error instanceof BackupConflictError || error instanceof BackupPausedError) {
        return {
          status: 409,
          body: { error: error.message }
        };
      }

      throw error;
    }
  }

  public pause() {
    this.scheduler.pause();
    return {
      message: "Backup cycles paused."
    };
  }

  public resume() {
    const nextCycleAt = this.scheduler.resume();
    return {
      message: "Backup cycles resumed.",
      nextCycleAt
    };
  }
}
