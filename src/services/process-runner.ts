import { spawn } from "node:child_process";

import { sanitizeErrorMessage } from "../utils/security";
import type { ProcessTerminator } from "./process-terminator";
import { ProcessTreeTerminator } from "./process-terminator";

export interface ProcessRunOptions {
  command: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  timeoutMs?: number;
  killGraceMs?: number;
}

export interface ProcessRunResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  pid?: number;
}

export interface ProcessRunner {
  run(options: ProcessRunOptions): Promise<ProcessRunResult>;
}

export class SpawnProcessRunner implements ProcessRunner {
  public constructor(
    private readonly terminator: ProcessTerminator = new ProcessTreeTerminator()
  ) {}

  public async run(options: ProcessRunOptions): Promise<ProcessRunResult> {
    return new Promise((resolve, reject) => {
      const child = spawn(options.command, options.args, {
        cwd: options.cwd,
        env: {
          ...process.env,
          ...options.env
        },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        detached: process.platform !== "win32"
      });

      let stdout = "";
      let stderr = "";
      let timedOut = false;
      let settled = false;
      let timeout: NodeJS.Timeout | undefined;
      let graceTimeout: NodeJS.Timeout | undefined;

      child.stdout.on("data", (chunk: Buffer | string) => {
        stdout += chunk.toString();
      });

      child.stderr.on("data", (chunk: Buffer | string) => {
        stderr += chunk.toString();
      });

      child.on("error", (error) => {
        if (settled) {
          return;
        }

        settled = true;
        if (timeout) {
          clearTimeout(timeout);
        }
        if (graceTimeout) {
          clearTimeout(graceTimeout);
        }

        reject(new Error(sanitizeErrorMessage(error)));
      });

      child.on("close", (exitCode) => {
        if (settled) {
          return;
        }

        settled = true;
        if (timeout) {
          clearTimeout(timeout);
        }
        if (graceTimeout) {
          clearTimeout(graceTimeout);
        }

        resolve({
          exitCode,
          stdout,
          stderr,
          timedOut,
          pid: child.pid
        });
      });

      if (options.timeoutMs) {
        timeout = setTimeout(async () => {
          if (settled) {
            return;
          }

          timedOut = true;
          try {
            if (child.pid) {
              await this.terminator.terminate(child.pid);
            }
          } catch {
            // Best effort before force termination.
          }

          graceTimeout = setTimeout(async () => {
            if (settled) {
              return;
            }

            try {
              if (child.pid) {
                await this.terminator.forceTerminate(child.pid);
              }
            } catch {
              // The process may already be gone.
            }
          }, options.killGraceMs ?? 5000);
        }, options.timeoutMs);
      }
    });
  }
}
