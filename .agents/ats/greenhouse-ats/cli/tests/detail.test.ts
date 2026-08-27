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
  test("strips HTML tags from the content field into description", async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          id: 1,
          title: "Engineer",
          updated_at: "2026-01-01T00:00:00Z",
          location: { name: "Remote" },
          absolute_url: "https://boards.greenhouse.io/acme/jobs/1",
          content: "<p>Build <b>things</b>.</p>",
        }),
        { status: 200 },
      )) as typeof fetch;
    const out = captureStdout();
    const code = await runDetail({ id: "1", company: "acme", companyName: "Acme Corp", format: "json" });
    expect(code).toBe(0);
    expect(JSON.parse(out.text).description).toBe("Build things .");
  });

  test("decodes HTML-escaped entities before stripping tags (real Greenhouse API returns content this way)", async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          id: 1,
          title: "Engineer",
          updated_at: "2026-01-01T00:00:00Z",
          location: { name: "Remote" },
          absolute_url: "https://boards.greenhouse.io/acme/jobs/1",
          content: "&lt;p&gt;Build &lt;b&gt;things&lt;/b&gt;.&lt;/p&gt;",
        }),
        { status: 200 },
      )) as typeof fetch;
    const out = captureStdout();
    const code = await runDetail({ id: "1", company: "acme", companyName: "Acme Corp", format: "json" });
    expect(code).toBe(0);
    expect(JSON.parse(out.text).description).toBe("Build things .");
  });

  test("404 (null job) exits 1 with NOT_FOUND", async () => {
    globalThis.fetch = (async () => new Response("", { status: 404 })) as typeof fetch;
    const code = await runDetail({ id: "999", company: "acme", companyName: "Acme Corp", format: "json" });
    expect(code).toBe(1);
  });
});
