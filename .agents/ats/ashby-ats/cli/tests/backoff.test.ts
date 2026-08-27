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

function stubFetch(responses: Array<() => Response>): { calls: number } {
  const state = { calls: 0 };
  globalThis.fetch = (async () => {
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
      () => new Response(JSON.stringify({ jobs: [] }), { status: 200 }),
    ]);
    const result = await fetchJSON<{ jobs: unknown[] }>("https://api.ashbyhq.com/posting-api/job-board/x?includeCompensation=false");
    expect(result?.jobs).toEqual([]);
    expect(state.calls).toBe(2);
  });

  test("returns null on a 404 without retrying", async () => {
    const state = stubFetch([() => new Response("", { status: 404 })]);
    const result = await fetchJSON("https://api.ashbyhq.com/posting-api/job-board/x?includeCompensation=false");
    expect(result).toBeNull();
    expect(state.calls).toBe(1);
  });

  test("gives up after the initial attempt plus six retries on persistent 5xx", async () => {
    instantTimers();
    const state = stubFetch([() => new Response("", { status: 500 })]);
    await expect(fetchJSON("https://api.ashbyhq.com/posting-api/job-board/x?includeCompensation=false")).rejects.toThrow(/500/);
    expect(state.calls).toBe(7);
  });
});
