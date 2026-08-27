import { describe, test, expect } from "bun:test";
import { runCLI } from "./helpers";

function parsedStderr(stderr: string): { error?: string; code?: string } {
  try {
    return JSON.parse(stderr);
  } catch {
    return {};
  }
}

describe("workday-ats CLI flag validation", () => {
  test("search without --tenant exits 1 with NO_TENANT", async () => {
    const result = await runCLI(["search", "--site", "External", "--company-name", "Acme"]);
    expect(result.exitCode).toBe(1);
    expect(parsedStderr(result.stderr).code).toBe("NO_TENANT");
  });

  test("search without --site exits 1 with NO_SITE", async () => {
    const result = await runCLI(["search", "--tenant", "acme.wd5", "--company-name", "Acme"]);
    expect(result.exitCode).toBe(1);
    expect(parsedStderr(result.stderr).code).toBe("NO_SITE");
  });

  test("search without --company-name exits 1 with NO_COMPANY_NAME", async () => {
    const result = await runCLI(["search", "--tenant", "acme.wd5", "--site", "External"]);
    expect(result.exitCode).toBe(1);
    expect(parsedStderr(result.stderr).code).toBe("NO_COMPANY_NAME");
  });

  test("detail without an externalPath exits 1 with NO_ID", async () => {
    const result = await runCLI(["detail", "--tenant", "acme.wd5", "--site", "External", "--company-name", "Acme"]);
    expect(result.exitCode).toBe(1);
    expect(parsedStderr(result.stderr).code).toBe("NO_ID");
  });

  test("unknown flag exits 1 with UNKNOWN_FLAG", async () => {
    const result = await runCLI(["search", "--tenant", "acme.wd5", "--site", "External", "--company-name", "Acme", "--bogus", "x"]);
    expect(result.exitCode).toBe(1);
    expect(parsedStderr(result.stderr).code).toBe("UNKNOWN_FLAG");
  });

  test("--help prints usage and exits 0", async () => {
    const result = await runCLI(["search", "--help"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("USAGE");
  });
});
