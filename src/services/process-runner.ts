import { spawn } from "node:child_process";

import { sanitizeErrorMessage } from "../utils/security";

export interface ProcessRunOptions {
  command: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  timeoutMs?: number;
}

export interface ProcessRunResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface ProcessRunner {
  run(options: ProcessRunOptions): Promise<ProcessRunResult>;
}

export class SpawnProcessRunner implements ProcessRunner {
  public async run(options: ProcessRunOptions): Promise<ProcessRunResult> {
    return new Promise((resolve, reject) => {
      const child = spawn(options.command, options.args, {
        cwd: options.cwd,
        env: {
          ...process.env,
          ...options.env
        },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true
      });

      let stdout = "";
      let stderr = "";
      let timedOut = false;
      let settled = false;
      let timeout: NodeJS.Timeout | undefined;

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

        resolve({
          exitCode,
          stdout,
          stderr,
          timedOut
        });
      });

      if (options.timeoutMs) {
        timeout = setTimeout(() => {
          if (settled) {
            return;
          }

          timedOut = true;
          child.kill("SIGKILL");
        }, options.timeoutMs);
      }
    });
  }
}
