import type { BackupScheduler } from "../scheduler/backup-scheduler";
import {
  BackupConflictError,
  BackupCycleService,
  BackupPausedError
} from "../services/backup-cycle-service";
import type { NotificationService } from "../services/notification-service";

export class BackupController {
  public constructor(
    private readonly cycleService: BackupCycleService,
    private readonly scheduler: BackupScheduler,
    private readonly notificationService: NotificationService
  ) {}

  public async runManualCycle() {
    try {
      const result = await this.cycleService.runBackupCycle("manual");
      return {
        status: 202,
        body: { message: "Backup cycle executed.", cycleId: result.cycleId }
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

  public async sendWebhookTest() {
    await this.notificationService.sendTestNotification();
    return {
      message: "Webhook test sent successfully."
    };
  }
}
