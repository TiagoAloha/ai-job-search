import { afterEach, describe, expect, test } from "bun:test";
import { runSearch } from "../src/commands/search";

const originalFetch = globalThis.fetch;
const originalStdoutWrite = process.stdout.write;

afterEach(() => {
  globalThis.fetch = originalFetch;
  process.stdout.write = originalStdoutWrite;
});

function stubPostings(jobs: unknown[]) {
  globalThis.fetch = (async () => new Response(JSON.stringify(jobs), { status: 200 })) as typeof fetch;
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
  test("maps Lever posting fields onto the shared Posting shape", async () => {
    stubPostings([
      {
        id: "abcd1234-uuid",
        text: "Software Engineer",
        categories: { location: "Copenhagen", team: "Engineering", commitment: "Full-time" },
        hostedUrl: "https://jobs.lever.co/acme/abcd1234-uuid",
        createdAt: 1690000000000,
      },
    ]);
    const out = captureStdout();
    const code = await runSearch({ company: "acme", companyName: "Acme Corp", format: "json" });
    expect(code).toBe(0);
    const parsed = JSON.parse(out.text);
    expect(parsed.results).toEqual([
      { id: "abcd1234-uuid", title: "Software Engineer", company: "Acme Corp", location: "Copenhagen", date: "2023-07-22", url: "https://jobs.lever.co/acme/abcd1234-uuid" },
    ]);
  });

  test("location null when categories omits it", async () => {
    stubPostings([{ id: "1", text: "X", categories: {}, hostedUrl: "https://jobs.lever.co/acme/1", createdAt: 1690000000000 }]);
    const out = captureStdout();
    await runSearch({ company: "acme", companyName: "Acme Corp", format: "json" });
    expect(JSON.parse(out.text).results[0].location).toBeNull();
  });

  test("--limit caps results client-side", async () => {
    stubPostings([
      { id: "1", text: "A", categories: {}, hostedUrl: "https://x/1", createdAt: 1690000000000 },
      { id: "2", text: "B", categories: {}, hostedUrl: "https://x/2", createdAt: 1690000000000 },
    ]);
    const out = captureStdout();
    await runSearch({ company: "acme", companyName: "Acme Corp", limit: 1, format: "json" });
    expect(JSON.parse(out.text).results).toHaveLength(1);
  });

  test("empty array response is a valid zero-result search", async () => {
    stubPostings([]);
    const out = captureStdout();
    const code = await runSearch({ company: "acme", companyName: "Acme Corp", format: "json" });
    expect(code).toBe(0);
    expect(JSON.parse(out.text).results).toEqual([]);
  });
});
