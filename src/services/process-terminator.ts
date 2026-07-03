import { spawn } from "node:child_process";

export interface ProcessTerminator {
  terminate(pid: number): Promise<void>;
  forceTerminate(pid: number): Promise<void>;
}

export type CommandRunner = (command: string, args: string[]) => Promise<void>;

function runCommand(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: "ignore",
      windowsHide: true
    });

    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0 || code === 128 || code === 255) {
        resolve();
        return;
      }

      reject(new Error(`${command} exited with code ${code}`));
    });
  });
}

export class ProcessTreeTerminator implements ProcessTerminator {
  public constructor(
    private readonly platform: NodeJS.Platform = process.platform,
    private readonly commandRunner: CommandRunner = runCommand
  ) {}

  public async terminate(pid: number): Promise<void> {
    if (this.platform === "win32") {
      await this.commandRunner("taskkill", ["/PID", String(pid), "/T"]);
      return;
    }

    process.kill(-pid, "SIGTERM");
  }

  public async forceTerminate(pid: number): Promise<void> {
    if (this.platform === "win32") {
      await this.commandRunner("taskkill", ["/PID", String(pid), "/T", "/F"]);
      return;
    }

    process.kill(-pid, "SIGKILL");
  }
}
