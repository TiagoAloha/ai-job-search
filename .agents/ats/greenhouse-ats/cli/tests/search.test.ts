import { afterEach, describe, expect, test } from "bun:test";
import { runSearch } from "../src/commands/search";

const originalFetch = globalThis.fetch;
const originalStdoutWrite = process.stdout.write;

afterEach(() => {
  globalThis.fetch = originalFetch;
  process.stdout.write = originalStdoutWrite;
});

function stubBoard(jobs: unknown[]) {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ jobs, meta: { total: jobs.length } }), { status: 200 })) as typeof fetch;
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
  test("maps Greenhouse job fields onto the shared Posting shape", async () => {
    stubBoard([
      {
        id: 123456,
        title: "Software Engineer",
        updated_at: "2026-08-01T12:00:00-04:00",
        location: { name: "Remote" },
        absolute_url: "https://boards.greenhouse.io/acme/jobs/123456",
      },
    ]);
    const out = captureStdout();
    const code = await runSearch({ company: "acme", companyName: "Acme Corp", format: "json" });
    expect(code).toBe(0);
    const parsed = JSON.parse(out.text);
    expect(parsed.results).toEqual([
      { id: "123456", title: "Software Engineer", company: "Acme Corp", location: "Remote", date: "2026-08-01", url: "https://boards.greenhouse.io/acme/jobs/123456" },
    ]);
  });

  test("location null when the board omits it", async () => {
    stubBoard([{ id: 1, title: "X", updated_at: "2026-01-01T00:00:00Z", location: null, absolute_url: "https://boards.greenhouse.io/acme/jobs/1" }]);
    const out = captureStdout();
    await runSearch({ company: "acme", companyName: "Acme Corp", format: "json" });
    expect(JSON.parse(out.text).results[0].location).toBeNull();
  });

  test("--limit caps results client-side", async () => {
    stubBoard([
      { id: 1, title: "A", updated_at: "2026-01-01T00:00:00Z", location: null, absolute_url: "https://x/1" },
      { id: 2, title: "B", updated_at: "2026-01-01T00:00:00Z", location: null, absolute_url: "https://x/2" },
    ]);
    const out = captureStdout();
    await runSearch({ company: "acme", companyName: "Acme Corp", limit: 1, format: "json" });
    expect(JSON.parse(out.text).results).toHaveLength(1);
  });

  test("empty jobs array is a valid zero-result search, not an error", async () => {
    stubBoard([]);
    const out = captureStdout();
    const code = await runSearch({ company: "acme", companyName: "Acme Corp", format: "json" });
    expect(code).toBe(0);
    expect(JSON.parse(out.text).results).toEqual([]);
  });
});
