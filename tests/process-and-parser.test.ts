import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { compareSnapshots } from "../src/services/database-snapshot-service";
import { parseRestoreListSchemas } from "../src/utils/dump-parser";
import { ProcessTreeTerminator } from "../src/services/process-terminator";
import { createDatabaseSnapshot } from "./helpers";

describe("dump parser", () => {
  it("parses structured schema counts from pg_restore --list output", () => {
    const result = parseRestoreListSchemas(`
; comment
SCHEMA - public
TABLE public.users
TABLE public.profiles
SCHEMA - auth
TABLE auth.users
`);

    expect(result.find((item) => item.schema === "public")?.objectCount).toBeGreaterThan(1);
    expect(result.find((item) => item.schema === "auth")?.objectCount).toBeGreaterThan(1);
  });

  it("detects schema and row drift in database snapshots", () => {
    const source = createDatabaseSnapshot();
    const target = createDatabaseSnapshot({
      tables: [
        { schema: "auth", table: "users" },
        { schema: "public", table: "profiles" },
        { schema: "public", table: "legacy_profiles" }
      ],
      rowCounts: [
        { schema: "auth", table: "users", rowCount: "10" },
        { schema: "public", table: "profiles", rowCount: "12" }
      ]
    });

    const report = compareSnapshots(source, target);

    expect(report.matched).toBe(false);
    expect(report.categories.tables.unexpected).toContain("public.legacy_profiles");
    expect(report.categories.rowCounts.mismatched).toContain("auth.users");
  });
});

describe("process terminator", () => {
  let killSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);
  });

  afterEach(() => {
    killSpy.mockRestore();
  });

  it("uses taskkill on Windows", async () => {
    const calls: Array<{ command: string; args: string[] }> = [];
    const terminator = new ProcessTreeTerminator("win32", async (command, args) => {
      calls.push({ command, args });
    });

    await terminator.terminate(123);
    await terminator.forceTerminate(123);

    expect(calls).toEqual([
      { command: "taskkill", args: ["/PID", "123", "/T"] },
      { command: "taskkill", args: ["/PID", "123", "/T", "/F"] }
    ]);
  });

  it("uses process groups on Linux", async () => {
    const terminator = new ProcessTreeTerminator("linux");

    await terminator.terminate(456);
    await terminator.forceTerminate(456);

    expect(killSpy).toHaveBeenNthCalledWith(1, -456, "SIGTERM");
    expect(killSpy).toHaveBeenNthCalledWith(2, -456, "SIGKILL");
  });
});
