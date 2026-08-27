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

// Real shape captured live from nvidia.wd5.myworkdayjobs.com's detail
// endpoint - every field the adapter reads lives nested under
// jobPostingInfo, not at the response root (see api-reference.md).
function detailFixture(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    jobPostingInfo: {
      id: "37f8d39432f0100387273c65905e0000",
      title: "Engineer",
      jobDescription: "<p>Build <b>things</b>.</p>",
      location: "Remote",
      postedOn: "Posted Today",
      startDate: "2026-08-27",
      jobReqId: "R-1",
      externalUrl: "https://acme.wd5.myworkdayjobs.com/External/job/Remote/Engineer_R-1",
      ...overrides,
    },
    hiringOrganization: { name: "Acme Corp", url: "" },
    similarJobs: [],
  };
}

describe("runDetail", () => {
  test("unwraps jobPostingInfo and maps every field, none left undefined", async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify(detailFixture()), { status: 200 })) as typeof fetch;
    const out = captureStdout();
    const code = await runDetail({ id: "/job/Remote/Engineer_R-1", tenant: "acme.wd5", site: "External", companyName: "Acme Corp", format: "json" });
    expect(code).toBe(0);
    const parsed = JSON.parse(out.text);
    expect(parsed.id).toBe("R-1"); // jobReqId, not externalPath
    expect(parsed.title).toBe("Engineer");
    expect(parsed.company).toBe("Acme Corp");
    expect(parsed.location).toBe("Remote");
    expect(parsed.date).toBe("2026-08-27"); // startDate is a genuine absolute date on the detail path
    expect(parsed.url).toBe("https://acme.wd5.myworkdayjobs.com/External/job/Remote/Engineer_R-1"); // externalUrl, real absolute URL
    expect(parsed.description).toBe("Build things .");
    for (const key of ["id", "title", "company", "location", "date", "url", "description"]) {
      expect(parsed[key]).not.toBeUndefined();
    }
  });

  test("decodes HTML-escaped entities before stripping tags (defensive for Workday API)", async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify(detailFixture({ jobDescription: "&lt;p&gt;Build &lt;b&gt;things&lt;/b&gt;.&lt;/p&gt;" })), {
        status: 200,
      })) as typeof fetch;
    const out = captureStdout();
    const code = await runDetail({ id: "/job/Remote/Engineer_R-1", tenant: "acme.wd5", site: "External", companyName: "Acme Corp", format: "json" });
    expect(code).toBe(0);
    expect(JSON.parse(out.text).description).toBe("Build things .");
  });

  test("location/date null when genuinely absent from the response", async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify(detailFixture({ location: null, startDate: null })), { status: 200 })) as typeof fetch;
    const out = captureStdout();
    const code = await runDetail({ id: "/job/Remote/Engineer_R-1", tenant: "acme.wd5", site: "External", companyName: "Acme Corp", format: "json" });
    expect(code).toBe(0);
    const parsed = JSON.parse(out.text);
    expect(parsed.location).toBeNull();
    expect(parsed.date).toBeNull();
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
