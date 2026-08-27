import { afterEach, describe, expect, test } from "bun:test";
import { runDetail } from "../src/commands/detail";

const originalFetch = globalThis.fetch;
const originalStdoutWrite = process.stdout.write;

afterEach(() => {
  globalThis.fetch = originalFetch;
  process.stdout.write = originalStdoutWrite;
});

function captureStdout(): { text: string } {
  const captured = { text: "" };
  process.stdout.write = ((chunk: string | Uint8Array) => {
    captured.text += chunk.toString();
    return true;
  }) as typeof process.stdout.write;
  return captured;
}

describe("runDetail", () => {
  test("passes descriptionPlain through as description", async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          id: "1",
          text: "Engineer",
          categories: { location: "Remote" },
          hostedUrl: "https://jobs.lever.co/acme/1",
          createdAt: 1690000000000,
          descriptionPlain: "Build things.",
        }),
        { status: 200 },
      )) as typeof fetch;
    const out = captureStdout();
    const code = await runDetail({ id: "1", company: "acme", companyName: "Acme Corp", format: "json" });
    expect(code).toBe(0);
    expect(JSON.parse(out.text).description).toBe("Build things.");
  });

  test("404 (null posting) exits 1 with NOT_FOUND", async () => {
    globalThis.fetch = (async () => new Response("", { status: 404 })) as typeof fetch;
    const code = await runDetail({ id: "999", company: "acme", companyName: "Acme Corp", format: "json" });
    expect(code).toBe(1);
  });
});
