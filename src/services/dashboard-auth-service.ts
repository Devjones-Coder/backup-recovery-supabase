import crypto from "node:crypto";

import type { AppConfig } from "../types/app";
import { safeTokenCompare } from "../utils/security";

interface SessionPayload {
  exp: number;
  nonce: string;
}

export class DashboardAuthService {
  private readonly cookieName = "dashboard_session";

  public constructor(private readonly config: AppConfig) {}

  public verifyPassword(password: string): boolean {
    return safeTokenCompare(this.config.dashboardPassword, password);
  }

  public isAuthenticated(cookieHeader: string | undefined): boolean {
    const token = this.getCookieValue(cookieHeader, this.cookieName);
    if (!token) {
      return false;
    }

    const [encodedPayload, providedSignature] = token.split(".");
    if (!encodedPayload || !providedSignature) {
      return false;
    }

    const expectedSignature = this.sign(encodedPayload);
    if (!safeTokenCompare(expectedSignature, providedSignature)) {
      return false;
    }

    try {
      const payload = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8")) as SessionPayload;
      return payload.exp > Date.now();
    } catch {
      return false;
    }
  }

  public createSessionCookie(): string {
    const payload: SessionPayload = {
      exp: Date.now() + this.config.dashboardSessionTtlHours * 60 * 60 * 1000,
      nonce: crypto.randomUUID()
    };
    const encodedPayload = Buffer.from(JSON.stringify(payload)).toString("base64url");
    const token = `${encodedPayload}.${this.sign(encodedPayload)}`;

    return this.serializeCookie(token, this.config.dashboardSessionTtlHours * 60 * 60);
  }

  public clearSessionCookie(): string {
    return this.serializeCookie("", 0);
  }

  private serializeCookie(value: string, maxAgeSeconds: number): string {
    return [
      `${this.cookieName}=${value}`,
      "Path=/dashboard",
      "HttpOnly",
      "SameSite=Lax",
      `Max-Age=${maxAgeSeconds}`,
      ...(this.config.nodeEnv === "production" ? ["Secure"] : [])
    ].join("; ");
  }

  private sign(value: string): string {
    return crypto.createHmac("sha256", this.config.dashboardPassword).update(value).digest("hex");
  }

  private getCookieValue(cookieHeader: string | undefined, key: string): string | undefined {
    if (!cookieHeader) {
      return undefined;
    }

    const cookie = cookieHeader
      .split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith(`${key}=`));

    return cookie ? cookie.slice(key.length + 1) : undefined;
  }
}
