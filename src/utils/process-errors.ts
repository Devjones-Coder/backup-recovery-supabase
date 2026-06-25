import { sanitizeErrorMessage } from "./security";

export function truncateOutput(text: string, maxLength = 4000): string {
  if (text.length <= maxLength) {
    return text;
  }

  return `${text.slice(0, maxLength)}... [truncated]`;
}

export function classifyProcessFailure(command: string, stderr: string, timedOut: boolean): string {
  const safeStderr = sanitizeErrorMessage(stderr);
  const lowered = safeStderr.toLowerCase();

  if (timedOut) {
    return `${command} timed out`;
  }

  if (lowered.includes("enoent") || lowered.includes("not recognized") || lowered.includes("no such file")) {
    return `${command} is not installed or not available in PATH`;
  }

  if (lowered.includes("password authentication failed")) {
    return `Invalid credential while running ${command}`;
  }

  if (lowered.includes("could not translate host name") || lowered.includes("name or service not known")) {
    return `Host unavailable while running ${command}`;
  }

  if (lowered.includes("no space left on device")) {
    return `Insufficient disk space while running ${command}`;
  }

  if (lowered.includes("permission denied")) {
    return `Permission denied while running ${command}`;
  }

  if (lowered.includes("unsupported version") || lowered.includes("server version mismatch")) {
    return `Incompatible PostgreSQL tool version for ${command}`;
  }

  return `${command} failed: ${truncateOutput(safeStderr || "Unknown process error")}`;
}
