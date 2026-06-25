import crypto from "node:crypto";

const REDACTION = "[REDACTED]";

export function sanitizeErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);

  return message
    .replace(/(postgres(?:ql)?:\/\/)([^@\s]+)@/gi, `$1${REDACTION}@`)
    .replace(/(bearer\s+)[^\s]+/gi, `$1${REDACTION}`)
    .replace(/(token|secret|password)=([^&\s]+)/gi, `$1=${REDACTION}`);
}

export function maskSensitiveText(text: string): string {
  return sanitizeErrorMessage(text);
}

export function safeTokenCompare(expected: string, received: string): boolean {
  const expectedBuffer = Buffer.from(expected);
  const receivedBuffer = Buffer.from(received);

  if (expectedBuffer.length !== receivedBuffer.length) {
    return false;
  }

  return crypto.timingSafeEqual(expectedBuffer, receivedBuffer);
}
