import type { RuntimeSettings } from "../types/app";
import type { RuntimeSettingsService } from "./runtime-settings-service";

export class DatabaseConnectionSettingsService {
  public constructor(private readonly settingsService: RuntimeSettingsService) {}

  public getSourceDatabaseUrl(): string {
    return this.settingsService.getSettings().sourceDatabaseUrl;
  }

  public getTargetDatabaseUrl(): string {
    return this.settingsService.getSettings().targetDatabaseUrl;
  }

  public getConnectionSettings(): Pick<RuntimeSettings, "sourceDatabaseUrl" | "targetDatabaseUrl"> {
    const settings = this.settingsService.getSettings();
    return {
      sourceDatabaseUrl: settings.sourceDatabaseUrl,
      targetDatabaseUrl: settings.targetDatabaseUrl
    };
  }
}
