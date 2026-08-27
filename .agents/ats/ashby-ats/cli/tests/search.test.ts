import { afterEach, describe, expect, test } from "bun:test";
import { runSearch } from "../src/commands/search";

const originalFetch = globalThis.fetch;
const originalStdoutWrite = process.stdout.write;

afterEach(() => {
  globalThis.fetch = originalFetch;
  process.stdout.write = originalStdoutWrite;
});

function stubBoard(jobs: unknown[]) {
  globalThis.fetch = (async () => new Response(JSON.stringify({ jobs }), { status: 200 })) as typeof fetch;
}

function captureStdout(): { text: string } {
  const captured = { text: "" };
  process.stdout.write = ((chunk: string | Uint8Array) => {
    captured.text += chunk.toString();
    return true;
  }) as typeof process.stdout.write;
  return captured;
}

describe("runSearch", () => {
  test("maps Ashby job fields onto the shared Posting shape", async () => {
    stubBoard([
      {
        id: "a1b2c3d4",
        title: "Software Engineer",
        location: "Remote",
        publishedAt: "2026-01-01T00:00:00.000Z",
        jobUrl: "https://jobs.ashbyhq.com/acme/a1b2c3d4",
      },
    ]);
    const out = captureStdout();
    const code = await runSearch({ company: "acme", companyName: "Acme Corp", format: "json" });
    expect(code).toBe(0);
    const parsed = JSON.parse(out.text);
    expect(parsed.results).toEqual([
      { id: "a1b2c3d4", title: "Software Engineer", company: "Acme Corp", location: "Remote", date: "2026-01-01", url: "https://jobs.ashbyhq.com/acme/a1b2c3d4" },
    ]);
  });

  test("location null when the job omits it", async () => {
    stubBoard([{ id: "1", title: "X", location: null, publishedAt: "2026-01-01T00:00:00.000Z", jobUrl: "https://jobs.ashbyhq.com/acme/1" }]);
    const out = captureStdout();
    await runSearch({ company: "acme", companyName: "Acme Corp", format: "json" });
    expect(JSON.parse(out.text).results[0].location).toBeNull();
  });

  test("--limit caps results client-side", async () => {
    stubBoard([
      { id: "1", title: "A", location: null, publishedAt: "2026-01-01T00:00:00.000Z", jobUrl: "https://x/1" },
      { id: "2", title: "B", location: null, publishedAt: "2026-01-01T00:00:00.000Z", jobUrl: "https://x/2" },
    ]);
    const out = captureStdout();
    await runSearch({ company: "acme", companyName: "Acme Corp", limit: 1, format: "json" });
    expect(JSON.parse(out.text).results).toHaveLength(1);
  });

  test("a 404 board (fetchJSON returns null) is a valid zero-result search", async () => {
    globalThis.fetch = (async () => new Response("", { status: 404 })) as typeof fetch;
    const out = captureStdout();
    const code = await runSearch({ company: "unknown-board", companyName: "Unknown", format: "json" });
    expect(code).toBe(0);
    expect(JSON.parse(out.text).results).toEqual([]);
  });
});
