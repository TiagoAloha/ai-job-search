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
  test("strips HTML from jobDescription", async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          title: "Engineer",
          externalPath: "/job/Remote/Engineer_R-1",
          locationsText: "Remote",
          postedOn: "Posted Today",
          bulletFields: ["R-1"],
          jobDescription: "<p>Build <b>things</b>.</p>",
        }),
        { status: 200 },
      )) as typeof fetch;
    const out = captureStdout();
    const code = await runDetail({ id: "/job/Remote/Engineer_R-1", tenant: "acme.wd5", site: "External", companyName: "Acme Corp", format: "json" });
    expect(code).toBe(0);
    expect(JSON.parse(out.text).description).toBe("Build things .");
  });

  test("decodes HTML-escaped entities before stripping tags (defensive for Workday API)", async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          title: "Engineer",
          externalPath: "/job/Remote/Engineer_R-1",
          locationsText: "Remote",
          postedOn: "Posted Today",
          bulletFields: ["R-1"],
          jobDescription: "&lt;p&gt;Build &lt;b&gt;things&lt;/b&gt;.&lt;/p&gt;",
        }),
        { status: 200 },
      )) as typeof fetch;
    const out = captureStdout();
    const code = await runDetail({ id: "/job/Remote/Engineer_R-1", tenant: "acme.wd5", site: "External", companyName: "Acme Corp", format: "json" });
    expect(code).toBe(0);
    expect(JSON.parse(out.text).description).toBe("Build things .");
  });

  test("an id that doesn't start with / exits 1 with BAD_ID (requisition codes aren't fetchable directly)", async () => {
    const code = await runDetail({ id: "R-12345", tenant: "acme.wd5", site: "External", companyName: "Acme Corp", format: "json" });
    expect(code).toBe(1);
  });

  test("404 (null job) exits 1 with NOT_FOUND", async () => {
    globalThis.fetch = (async () => new Response("", { status: 404 })) as typeof fetch;
    const code = await runDetail({ id: "/job/Remote/Missing_R-9", tenant: "acme.wd5", site: "External", companyName: "Acme Corp", format: "json" });
    expect(code).toBe(1);
  });
});
