import { afterEach, describe, expect, test } from "bun:test";
import { runSearch } from "../src/commands/search";

const originalFetch = globalThis.fetch;
const originalStdoutWrite = process.stdout.write;

afterEach(() => {
  globalThis.fetch = originalFetch;
  process.stdout.write = originalStdoutWrite;
});

function stubJobs(jobPostings: unknown[]) {
  globalThis.fetch = (async () => new Response(JSON.stringify({ total: jobPostings.length, jobPostings }), { status: 200 })) as typeof fetch;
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
  test("maps Workday job fields onto the shared Posting shape; date is always null", async () => {
    stubJobs([
      { title: "Software Engineer", externalPath: "/job/Remote/Software-Engineer_R-12345", locationsText: "Remote", postedOn: "Posted 3 Days Ago", bulletFields: ["R-12345"] },
    ]);
    const out = captureStdout();
    const code = await runSearch({ tenant: "acme.wd5", site: "External", companyName: "Acme Corp", format: "json" });
    expect(code).toBe(0);
    const parsed = JSON.parse(out.text);
    expect(parsed.results).toEqual([
      {
        id: "R-12345",
        title: "Software Engineer",
        company: "Acme Corp",
        location: "Remote",
        date: null,
        url: "https://acme.wd5.myworkdayjobs.com/en-US/External/job/Remote/Software-Engineer_R-12345",
      },
    ]);
  });

  test("falls back to externalPath as id when bulletFields is empty", async () => {
    stubJobs([{ title: "X", externalPath: "/job/Remote/X_R-1", locationsText: null, postedOn: null, bulletFields: [] }]);
    const out = captureStdout();
    await runSearch({ tenant: "acme.wd5", site: "External", companyName: "Acme Corp", format: "json" });
    expect(JSON.parse(out.text).results[0].id).toBe("/job/Remote/X_R-1");
  });

  test("--limit caps results client-side", async () => {
    stubJobs([
      { title: "A", externalPath: "/1", locationsText: null, postedOn: null, bulletFields: ["R-1"] },
      { title: "B", externalPath: "/2", locationsText: null, postedOn: null, bulletFields: ["R-2"] },
    ]);
    const out = captureStdout();
    await runSearch({ tenant: "acme.wd5", site: "External", companyName: "Acme Corp", limit: 1, format: "json" });
    expect(JSON.parse(out.text).results).toHaveLength(1);
  });

  test("empty jobPostings array is a valid zero-result search", async () => {
    stubJobs([]);
    const out = captureStdout();
    const code = await runSearch({ tenant: "acme.wd5", site: "External", companyName: "Acme Corp", format: "json" });
    expect(code).toBe(0);
    expect(JSON.parse(out.text).results).toEqual([]);
  });
});
