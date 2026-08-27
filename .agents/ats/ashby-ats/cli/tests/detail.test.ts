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
  test("filters the board list to the matching id and strips HTML", async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          jobs: [
            { id: "1", title: "Other", location: "Remote", publishedAt: "2026-01-01T00:00:00.000Z", jobUrl: "https://x/1", descriptionHtml: "<p>Nope.</p>" },
            { id: "2", title: "Engineer", location: "Remote", publishedAt: "2026-01-01T00:00:00.000Z", jobUrl: "https://x/2", descriptionHtml: "<p>Build <b>things</b>.</p>" },
          ],
        }),
        { status: 200 },
      )) as typeof fetch;
    const out = captureStdout();
    const code = await runDetail({ id: "2", company: "acme", companyName: "Acme Corp", format: "json" });
    expect(code).toBe(0);
    const parsed = JSON.parse(out.text);
    expect(parsed.title).toBe("Engineer");
    expect(parsed.description).toBe("Build things .");
  });

  test("decodes HTML-escaped entities before stripping tags (defensive for Ashby API)", async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          jobs: [
            { id: "1", title: "Engineer", location: "Remote", publishedAt: "2026-01-01T00:00:00.000Z", jobUrl: "https://x/1", descriptionHtml: "&lt;p&gt;Build &lt;b&gt;things&lt;/b&gt;.&lt;/p&gt;" },
          ],
        }),
        { status: 200 },
      )) as typeof fetch;
    const out = captureStdout();
    const code = await runDetail({ id: "1", company: "acme", companyName: "Acme Corp", format: "json" });
    expect(code).toBe(0);
    expect(JSON.parse(out.text).description).toBe("Build things .");
  });

  test("id not present in the board list exits 1 with NOT_FOUND", async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({ jobs: [] }), { status: 200 })) as typeof fetch;
    const code = await runDetail({ id: "999", company: "acme", companyName: "Acme Corp", format: "json" });
    expect(code).toBe(1);
  });
});
