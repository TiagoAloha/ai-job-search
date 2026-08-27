import { describe, test, expect } from "bun:test";
import { runCLI } from "./helpers";

function parsedStderr(stderr: string): { error?: string; code?: string } {
  try {
    return JSON.parse(stderr);
  } catch {
    return {};
  }
}

describe("greenhouse-ats CLI flag validation", () => {
  test("search without --company exits 1 with NO_COMPANY", async () => {
    const result = await runCLI(["search", "--company-name", "Acme"]);
    expect(result.exitCode).toBe(1);
    expect(parsedStderr(result.stderr).code).toBe("NO_COMPANY");
  });

  test("search without --company-name exits 1 with NO_COMPANY_NAME", async () => {
    const result = await runCLI(["search", "--company", "acme"]);
    expect(result.exitCode).toBe(1);
    expect(parsedStderr(result.stderr).code).toBe("NO_COMPANY_NAME");
  });

  test("detail without an id exits 1 with NO_ID", async () => {
    const result = await runCLI(["detail", "--company", "acme", "--company-name", "Acme"]);
    expect(result.exitCode).toBe(1);
    expect(parsedStderr(result.stderr).code).toBe("NO_ID");
  });

  test("unknown flag exits 1 with UNKNOWN_FLAG", async () => {
    const result = await runCLI(["search", "--company", "acme", "--company-name", "Acme", "--bogus", "x"]);
    expect(result.exitCode).toBe(1);
    expect(parsedStderr(result.stderr).code).toBe("UNKNOWN_FLAG");
  });

  test("--help prints usage and exits 0", async () => {
    const result = await runCLI(["search", "--help"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("USAGE");
  });
});
