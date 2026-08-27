import { afterEach, describe, expect, test } from "bun:test";
import { fetchJSON } from "../src/helpers";

const originalFetch = globalThis.fetch;
const originalSetTimeout = globalThis.setTimeout;

afterEach(() => {
  globalThis.fetch = originalFetch;
  globalThis.setTimeout = originalSetTimeout;
});

function instantTimers() {
  globalThis.setTimeout = ((fn: () => void) => originalSetTimeout(fn, 0)) as unknown as typeof setTimeout;
}

function stubFetch(responses: Array<() => Response>): { calls: number; lastInit?: RequestInit } {
  const state: { calls: number; lastInit?: RequestInit } = { calls: 0 };
  globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    state.lastInit = init;
    const i = Math.min(state.calls, responses.length - 1);
    state.calls++;
    return responses[i]();
  }) as unknown as typeof fetch;
  return state;
}

describe("fetchJSON retry/backoff", () => {
  test("retries a 429 and succeeds on the next attempt", async () => {
    instantTimers();
    const state = stubFetch([
      () => new Response("", { status: 429 }),
      () => new Response(JSON.stringify({ total: 0, jobPostings: [] }), { status: 200 }),
    ]);
    const result = await fetchJSON<{ total: number }>("https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/External/jobs", {
      method: "POST",
      body: { appliedFacets: {}, limit: 20, offset: 0, searchText: "" },
    });
    expect(result?.total).toBe(0);
    expect(state.calls).toBe(2);
  });

  test("sends the POST body as JSON", async () => {
    const state = stubFetch([() => new Response(JSON.stringify({ total: 0, jobPostings: [] }), { status: 200 })]);
    await fetchJSON("https://x/wday/cxs/acme/External/jobs", { method: "POST", body: { limit: 20 } });
    expect(state.lastInit?.method).toBe("POST");
    expect(state.lastInit?.body).toBe(JSON.stringify({ limit: 20 }));
  });

  test("returns null on a 404 without retrying", async () => {
    const state = stubFetch([() => new Response("", { status: 404 })]);
    const result = await fetchJSON("https://x/wday/cxs/acme/External/jobs", { method: "POST", body: {} });
    expect(result).toBeNull();
    expect(state.calls).toBe(1);
  });

  test("gives up after the initial attempt plus six retries on persistent 5xx", async () => {
    instantTimers();
    const state = stubFetch([() => new Response("", { status: 500 })]);
    await expect(fetchJSON("https://x/wday/cxs/acme/External/jobs", { method: "POST", body: {} })).rejects.toThrow(/500/);
    expect(state.calls).toBe(7);
  });
});
