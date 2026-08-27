# Company Career-Page Scraping Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add `/scrape-companies` (a skill, triggered like `/scrape`) and `/add-company` (a generator command, parallel to `/add-portal`) to ai-job-search, so the user can track vacancies at a configurable list of companies — via four reusable ATS adapter CLIs (Greenhouse, Lever, Ashby, Workday) plus a bespoke WebFetch-recipe fallback — feeding the existing `job_scraper/seen_jobs.json` / `/rank` pipeline with zero changes to either.

**Architecture:** Four small zero-dependency bun/TS CLIs live under a new `.agents/ats/` directory (kept out of `.agents/skills/` so `/scrape`'s existing portal auto-discovery never sees them). `/add-company` resolves each company to one adapter + board token (or a bespoke recipe) once, caching the result in `company_scraper/companies.json`. `/scrape-companies` (a new `.claude/skills/company-scraper/` skill, no command file — same pattern as `/scrape` itself) dispatches every active company to its resolved adapter/recipe each run and writes results into `job_scraper/seen_jobs.json` tagged `source: "company"`.

**Tech Stack:** Bun + TypeScript (adapters, matching the existing portal-CLI stack), `bun:test` with stubbed `fetch` for network-free CI tests, Claude Code skill/command markdown for orchestration.

**Spec:** `docs/superpowers/specs/2026-08-27-career-page-scraping-design.md`

## Global Constraints

- Zero runtime dependencies in every adapter CLI (`bun install` pulls only dev types) — matches the portal-skill contract.
- Adapter CLIs live under `.agents/ats/<name>/cli/`, never `.agents/skills/` — `/scrape` auto-discovers everything under `.agents/skills/*/SKILL.md` as a portal, and an ATS adapter's `--company` flag would misfire there.
- Adapter output shape is exactly `{ "meta": { "count": N, "page": 1 }, "results": [{ id, title, company, location, date, url }] }` — `null` for missing values, never omitted keys. `id`/`title`/`company`/`location`/`date`/`url` are always present as keys.
- Errors go to **stderr** as `{ "error": "...", "code": "..." }` with exit code `1`. Never write errors to stdout.
- Backoff with jitter on 429/5xx (max 6 retries), matching `htmlFetch`'s schedule in `linkedin-search/cli/src/helpers.ts` (500ms base, doubling, capped at 8s, plus up to 500ms jitter).
- CI never makes live network calls (existing repo policy) — every adapter test stubs `globalThis.fetch`; nothing in this plan's automated test suite hits a real ATS endpoint.
- `company_scraper/` (the whole directory: `companies.json` + `recipes/`) is personal data and must be gitignored, mirroring `gmail_sync/`.
- Live verification (an adapter actually returning real results for a real company) is manual, on-demand, never part of CI — same split the repo already draws for portal CLIs.

---

## Task 1: CI discovery, gitignore, and security-guards updates

This is a prerequisite: every later task's tests need to be picked up by CI, and `company_scraper/companies.json` must never get committed once it exists.

**Files:**
- Modify: `.github/workflows/ci.yml` (the `discover-clis` and `cli-checks` jobs)
- Modify: `.gitignore`
- Modify: `tools/security_guards.py`

**Interfaces:**
- Produces: CI automatically typechecks + tests any `bun` CLI found under `.agents/skills/*/cli/` **or** `.agents/ats/*/cli/`, keyed by its full relative directory path (not just a bare name) so both roots can coexist without a naming collision.

- [ ] **Step 1: Update the `discover-clis` job to search both CLI roots**

In `.github/workflows/ci.yml`, replace the `discover-clis` job's `id: list` step:

```yaml
  discover-clis:
    name: Discover portal + ATS CLIs
    runs-on: ubuntu-latest
    outputs:
      tools: ${{ steps.list.outputs.tools }}
    steps:
      - uses: actions/checkout@34e114876b0b11c390a56381ad16ebd13914f8d5 # v4
      - id: list
        run: |
          tools=$(find .agents/skills .agents/ats -mindepth 3 -maxdepth 3 -path '*/cli/package.json' 2>/dev/null \
            | xargs -n1 dirname | sort | jq -R . | jq -cs .)
          echo "Discovered CLIs: $tools"
          echo "tools=$tools" >> "$GITHUB_OUTPUT"
```

`find` with two path arguments tolerates one not existing yet (it just emits an stderr line for the missing one, suppressed by `2>/dev/null`) — this matters because `.agents/ats/` doesn't exist until Task 2. The matrix now carries full CLI directory paths (e.g. `.agents/skills/jobindex-search/cli`) instead of bare names, so there is no ambiguity between the two roots.

- [ ] **Step 2: Update the `cli-checks` job to use the path directly**

Replace every `working-directory: .agents/skills/${{ matrix.tool }}/cli` in the `cli-checks` job with `working-directory: ${{ matrix.tool }}`:

```yaml
  cli-checks:
    name: CLI checks ${{ matrix.tool }}
    needs: discover-clis
    if: needs.discover-clis.outputs.tools != '[]'
    runs-on: ubuntu-latest
    strategy:
      fail-fast: false
      matrix:
        tool: ${{ fromJSON(needs.discover-clis.outputs.tools) }}
    steps:
      - uses: actions/checkout@34e114876b0b11c390a56381ad16ebd13914f8d5 # v4
      - uses: oven-sh/setup-bun@0c5077e51419868618aeaa5fe8019c62421857d6 # v2
      - run: bun install
        working-directory: ${{ matrix.tool }}
      - run: bun run typecheck
        working-directory: ${{ matrix.tool }}
      - name: Run fixture/mock tests when present
        run: |
          if find tests -type f -name '*.test.ts' | grep -q .; then
            bun test
          else
            echo "No Bun tests found for ${{ matrix.tool }}; skipping"
          fi
        working-directory: ${{ matrix.tool }}
```

The job display name now shows a path (e.g. `CLI checks .agents/ats/greenhouse-ats/cli`) rather than a bare tool name — a deliberate simplicity trade-off over a prettier but collision-prone bare-name matrix.

- [ ] **Step 3: Verify the discovery command locally**

Run the same pipeline Step 1 added, from the repo root, before `.agents/ats/` exists:

```bash
find .agents/skills .agents/ats -mindepth 3 -maxdepth 3 -path '*/cli/package.json' 2>/dev/null \
  | xargs -n1 dirname | sort | jq -R . | jq -cs .
```

Expected: a JSON array listing the six existing portal CLI directories under `.agents/skills/` (e.g. `.agents/skills/jobindex-search/cli`), with no error despite `.agents/ats` not existing.

- [ ] **Step 4: Add the `company_scraper/` gitignore rule**

In `.gitignore`, add a new section near the other personal-state directories (after the `upskill/` block, before `company_research/*.json`):

```
# Company career-page scraper state (personal - which companies the user is
# targeting, resolved ATS tokens, bespoke-site recipes). Whole directory,
# same pattern as gmail_sync/.
company_scraper/
```

- [ ] **Step 5: Register the rule in `tools/security_guards.py`**

In `REQUIRED_IGNORE_RULES`, add `"company_scraper/"` immediately after the existing `"reports/"` entry:

```python
    "reports/",
    "company_scraper/",
    "upskill/*.md",
```

- [ ] **Step 6: Run the guard scripts to confirm they pass**

```bash
python3 tools/security_guards.py
python3 tools/lint_skills.py
```

Expected: both print `OK` — `security_guards.py` because `company_scraper/` is now a recognized required rule (not a widening), `lint_skills.py` because nothing under `.claude/` changed yet.

- [ ] **Step 7: Commit**

```bash
git add .github/workflows/ci.yml .gitignore tools/security_guards.py
git commit -m "ci: discover CLIs under .agents/ats/ too; gitignore company_scraper/"
```

---

## Task 2: Greenhouse ATS adapter

Greenhouse's [Job Board API](https://developers.greenhouse.io/job-board.html) is public, unauthenticated, and stable — the reference implementation the other three adapters' scaffolding mirrors.

**Files:**
- Create: `.agents/ats/greenhouse-ats/api-reference.md`
- Create: `.agents/ats/greenhouse-ats/cli/package.json`
- Create: `.agents/ats/greenhouse-ats/cli/tsconfig.json`
- Create: `.agents/ats/greenhouse-ats/cli/README.md`
- Create: `.agents/ats/greenhouse-ats/cli/src/cli.ts`
- Create: `.agents/ats/greenhouse-ats/cli/src/helpers.ts`
- Create: `.agents/ats/greenhouse-ats/cli/src/commands/search.ts`
- Create: `.agents/ats/greenhouse-ats/cli/src/commands/detail.ts`
- Test: `.agents/ats/greenhouse-ats/cli/tests/helpers.ts`
- Test: `.agents/ats/greenhouse-ats/cli/tests/backoff.test.ts`
- Test: `.agents/ats/greenhouse-ats/cli/tests/search.test.ts`
- Test: `.agents/ats/greenhouse-ats/cli/tests/detail.test.ts`
- Test: `.agents/ats/greenhouse-ats/cli/tests/cli-flag-validation.test.ts`

**Interfaces:**
- Consumes: nothing (first adapter, establishes the pattern).
- Produces: `bun run .agents/ats/greenhouse-ats/cli/src/cli.ts search --company <token> --company-name <name> [--format json|table|plain] [--limit N]` and `... detail <id> --company <token> [--format json|plain]`. Output shape per Global Constraints. `fetchJSON(url, init?)` and `writeError(error, code)` exported from `helpers.ts` for the other three adapters to structurally mirror (not import — each adapter is self-contained).

- [ ] **Step 1: Write the API reference doc**

Create `.agents/ats/greenhouse-ats/api-reference.md`:

```markdown
# Greenhouse Job Board API — reference

Public, unauthenticated JSON API. No rate-limit documentation published;
this adapter backs off on 429/5xx like every other CLI in this repo.

## Search (list a company's open postings)

    GET https://boards-api.greenhouse.io/v1/boards/{board_token}/jobs?content=true

`{board_token}` is the slug in the company's `boards.greenhouse.io/<token>`
URL. `content=true` includes each job's HTML description inline (needed so
`detail` doesn't require a second request per job).

Response:

```json
{
  "jobs": [
    {
      "id": 123456,
      "title": "Software Engineer",
      "updated_at": "2026-08-01T12:00:00-04:00",
      "location": { "name": "Remote" },
      "absolute_url": "https://boards.greenhouse.io/acme/jobs/123456",
      "content": "<p>...</p>"
    }
  ],
  "meta": { "total": 1 }
}
```

## Detail (single posting)

    GET https://boards-api.greenhouse.io/v1/boards/{board_token}/jobs/{job_id}?questions=true

Returns one job object in the same shape as an item in `jobs[]` above.

## Quirks

- No field carries the company's display name — the adapter takes it via
  `--company-name` instead of trying to derive it from the response.
- `updated_at` is the last-modified date, not the original posting date;
  Greenhouse's public API does not expose a separate "posted" date. Used as
  `date` anyway since it is the closest available signal, truncated to
  `YYYY-MM-DD`.
- A `board_token` with zero postings returns `{"jobs": [], "meta": {"total": 0}}`,
  not a 404 — treat an empty array as a valid, successful result.
```

- [ ] **Step 2: Write `package.json`**

```json
{
  "name": "greenhouse-ats-cli",
  "version": "1.0.0",
  "description": "CLI for fetching a company's open postings from Greenhouse's public Job Board API — no authentication, zero runtime dependencies.",
  "type": "module",
  "main": "src/cli.ts",
  "bin": {
    "greenhouse-ats": "src/cli.ts"
  },
  "scripts": {
    "start": "bun run src/cli.ts",
    "test": "bun test --timeout 30000",
    "typecheck": "tsc --noEmit"
  },
  "dependencies": {},
  "devDependencies": {
    "typescript": "^5.4.0",
    "@types/bun": "1.3.14"
  }
}
```

- [ ] **Step 3: Write `tsconfig.json`**

```json
{
  "compilerOptions": {
    "target": "ESNext",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "types": ["bun"],
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true,
    "allowImportingTsExtensions": true,
    "verbatimModuleSyntax": true
  },
  "include": ["src/**/*.ts"]
}
```

- [ ] **Step 4: Write `src/helpers.ts`**

```typescript
// Data source: Greenhouse's public Job Board API. No authentication required.
// See ../api-reference.md for the endpoint shapes.

export function boardUrl(token: string): string {
  return `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(token)}/jobs?content=true`
}

export function jobUrl(token: string, id: string): string {
  return `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(token)}/jobs/${encodeURIComponent(id)}?questions=true`
}

export function writeError(error: string, code: string): void {
  process.stderr.write(JSON.stringify({ error, code }) + "\n")
}

const UA = "Mozilla/5.0 (compatible; greenhouse-ats-cli/1.0)"

/** Fetch JSON with exponential backoff on 429/5xx. Returns null on a 404. */
export async function fetchJSON<T>(url: string): Promise<T | null> {
  const maxRetries = 6
  let delay = 500
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const response = await fetch(url, {
      headers: { "User-Agent": UA, Accept: "application/json" },
      signal: AbortSignal.timeout(15000),
    })
    if (response.status === 429 || response.status >= 500) {
      if (attempt === maxRetries) {
        throw new Error(`Request failed: ${response.status} ${response.statusText}`)
      }
      const jitter = Math.floor(Math.random() * 500)
      await new Promise((r) => setTimeout(r, delay + jitter))
      delay = Math.min(delay * 2, 8000)
      continue
    }
    if (response.status === 404) return null
    if (!response.ok) {
      throw new Error(`Request failed: ${response.status} ${response.statusText}`)
    }
    return (await response.json()) as T
  }
  throw new Error("Request failed after max retries")
}

export interface GreenhouseJob {
  id: number
  title: string
  updated_at: string
  location: { name: string } | null
  absolute_url: string
  content?: string
}

export interface GreenhouseBoard {
  jobs: GreenhouseJob[]
  meta: { total: number }
}

export interface Posting {
  id: string
  title: string
  company: string
  location: string | null
  date: string | null
  url: string
}

export function toPosting(job: GreenhouseJob, companyName: string): Posting {
  return {
    id: String(job.id),
    title: job.title,
    company: companyName,
    location: job.location?.name ?? null,
    date: job.updated_at ? job.updated_at.slice(0, 10) : null,
    url: job.absolute_url,
  }
}
```

- [ ] **Step 5: Write `src/commands/search.ts`**

```typescript
import { boardUrl, fetchJSON, toPosting, writeError, type GreenhouseBoard, type Posting } from "../helpers.js"

export interface SearchOpts {
  company: string
  companyName: string
  limit?: number
  format: "json" | "table" | "plain"
}

function renderTable(postings: Posting[]): string {
  if (postings.length === 0) return "No results."
  const rows = postings.map((p) => {
    const title = p.title.slice(0, 42).padEnd(42)
    const loc = (p.location || "—").slice(0, 24).padEnd(24)
    const date = p.date || "—"
    return `${p.id.padEnd(11)} ${title} ${loc} ${date}`
  })
  const header = "ID".padEnd(11) + " " + "TITLE".padEnd(42) + " " + "LOCATION".padEnd(24) + " DATE"
  return [header, "-".repeat(header.length), ...rows].join("\n")
}

export async function runSearch(opts: SearchOpts): Promise<number> {
  try {
    const board = await fetchJSON<GreenhouseBoard>(boardUrl(opts.company))
    let postings = (board?.jobs ?? []).map((j) => toPosting(j, opts.companyName))
    if (opts.limit !== undefined && opts.limit >= 0) postings = postings.slice(0, opts.limit)

    if (opts.format === "table") {
      process.stdout.write(renderTable(postings) + "\n")
    } else if (opts.format === "plain") {
      process.stdout.write(
        postings
          .map((p) => `${p.title}\n  ${p.company} · ${p.location || "—"} · ${p.date || "—"}\n  id: ${p.id}\n  ${p.url}`)
          .join("\n\n") + "\n",
      )
    } else {
      process.stdout.write(JSON.stringify({ meta: { count: postings.length, page: 1 }, results: postings }, null, 2) + "\n")
    }
    return 0
  } catch (e) {
    writeError(e instanceof Error ? e.message : String(e), "SEARCH_FAILED")
    return 1
  }
}
```

- [ ] **Step 6: Write `src/commands/detail.ts`**

```typescript
import { fetchJSON, jobUrl, toPosting, writeError, type GreenhouseJob } from "../helpers.js"

export interface DetailOpts {
  id: string
  company: string
  companyName: string
  format: "json" | "plain"
}

export async function runDetail(opts: DetailOpts): Promise<number> {
  try {
    const job = await fetchJSON<GreenhouseJob>(jobUrl(opts.company, opts.id))
    if (!job) {
      writeError(`no posting found for id "${opts.id}" on board "${opts.company}"`, "NOT_FOUND")
      return 1
    }
    const posting = toPosting(job, opts.companyName)
    const description = job.content
      ? job.content.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()
      : null

    if (opts.format === "plain") {
      process.stdout.write(
        `${posting.title}\n${posting.company} · ${posting.location || "—"}\n\n${description || "(no description)"}\n`,
      )
    } else {
      process.stdout.write(JSON.stringify({ ...posting, description }, null, 2) + "\n")
    }
    return 0
  } catch (e) {
    writeError(e instanceof Error ? e.message : String(e), "DETAIL_FAILED")
    return 1
  }
}
```

- [ ] **Step 7: Write `src/cli.ts`**

```typescript
#!/usr/bin/env bun
// CLI for fetching a company's open postings from Greenhouse's public Job
// Board API. No authentication, zero runtime dependencies. See
// ../api-reference.md for endpoint details.

import { runSearch, type SearchOpts } from "./commands/search.js"
import { runDetail, type DetailOpts } from "./commands/detail.js"

interface Flags {
  _: string[]
  [k: string]: string | boolean | string[]
}

function parseFlags(argv: string[]): Flags {
  const flags: Flags = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith("--") || a.startsWith("-")) {
      const key = a.replace(/^-+/, "")
      const next = argv[i + 1]
      if (next === undefined || next.startsWith("-")) {
        flags[key] = true
      } else {
        flags[key] = next
        i++
      }
    } else {
      ;(flags._ as string[]).push(a)
    }
  }
  return flags
}

const HELP = `greenhouse-ats-cli — fetch a company's open postings from Greenhouse

USAGE
  bun run src/cli.ts search --company <board_token> --company-name <name> [flags]
  bun run src/cli.ts detail <id> --company <board_token> --company-name <name> [--format json|plain]

SEARCH FLAGS
  --company <token>       Greenhouse board token, e.g. "acme" (from boards.greenhouse.io/acme). REQUIRED.
  --company-name <name>   Display name to stamp on every result's "company" field. REQUIRED.
  --limit <n>              Cap results emitted (client-side).
  --format <fmt>           json (default) | table | plain.

EXAMPLES
  bun run src/cli.ts search --company acme --company-name "Acme Corp" --format table
  bun run src/cli.ts detail 123456 --company acme --company-name "Acme Corp" --format plain
`

const KNOWN_FLAGS: Record<string, Set<string>> = {
  search: new Set(["company", "company-name", "limit", "format", "help", "h"]),
  detail: new Set(["company", "company-name", "format", "help", "h"]),
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2)
  const flags = parseFlags(argv)
  const cmd = (flags._ as string[])[0]

  if (!cmd || flags.help || flags.h) {
    process.stdout.write(HELP)
    return cmd ? 0 : 1
  }

  const knownFlags = KNOWN_FLAGS[cmd]
  if (knownFlags) {
    for (const key of Object.keys(flags)) {
      if (key === "_" || knownFlags.has(key)) continue
      process.stderr.write(JSON.stringify({ error: `unknown flag --${key} for '${cmd}'`, code: "UNKNOWN_FLAG" }) + "\n")
      return 1
    }
  }

  const company = typeof flags.company === "string" ? flags.company : undefined
  const companyName = typeof flags["company-name"] === "string" ? flags["company-name"] : undefined

  if (cmd === "search") {
    if (!company) {
      process.stderr.write(JSON.stringify({ error: "the --company flag is required (the Greenhouse board token)", code: "NO_COMPANY" }) + "\n")
      return 1
    }
    if (!companyName) {
      process.stderr.write(JSON.stringify({ error: "the --company-name flag is required (display name for results)", code: "NO_COMPANY_NAME" }) + "\n")
      return 1
    }
    let limit: number | undefined
    if (flags.limit !== undefined) {
      const v = parseInt(flags.limit as string, 10)
      if (isNaN(v)) {
        process.stderr.write(JSON.stringify({ error: `--limit must be a number, got "${flags.limit}"`, code: "BAD_ARG" }) + "\n")
        return 1
      }
      limit = v
    }
    const fmt = (flags.format as string) || "json"
    const opts: SearchOpts = {
      company,
      companyName,
      limit,
      format: (["json", "table", "plain"].includes(fmt) ? fmt : "json") as SearchOpts["format"],
    }
    return runSearch(opts)
  }

  if (cmd === "detail") {
    const id = (flags._ as string[])[1]
    if (!id) {
      process.stderr.write(JSON.stringify({ error: "detail requires an <id>", code: "NO_ID" }) + "\n")
      return 1
    }
    if (!company) {
      process.stderr.write(JSON.stringify({ error: "the --company flag is required (the Greenhouse board token)", code: "NO_COMPANY" }) + "\n")
      return 1
    }
    if (!companyName) {
      process.stderr.write(JSON.stringify({ error: "the --company-name flag is required (display name for results)", code: "NO_COMPANY_NAME" }) + "\n")
      return 1
    }
    const fmt = (flags.format as string) || "json"
    const opts: DetailOpts = { id, company, companyName, format: (fmt === "plain" ? "plain" : "json") as DetailOpts["format"] }
    return runDetail(opts)
  }

  process.stderr.write(JSON.stringify({ error: `Unknown command "${cmd}"`, code: "BAD_CMD" }) + "\n")
  return 1
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    process.stderr.write(JSON.stringify({ error: e instanceof Error ? e.message : String(e), code: "INTERNAL_ERROR" }) + "\n")
    process.exit(1)
  })
```

- [ ] **Step 8: Write `README.md`**

```markdown
# greenhouse-ats-cli

Fetches a company's open postings from Greenhouse's public Job Board API.
No authentication, zero runtime dependencies. See `../api-reference.md` for
the endpoint shapes this wraps.

## Usage

    bun run src/cli.ts search --company <board_token> --company-name "<Name>" [--format json|table|plain] [--limit N]
    bun run src/cli.ts detail <id> --company <board_token> --company-name "<Name>" [--format json|plain]

Invoked by `/add-company` (to resolve and verify a Greenhouse-hosted
company) and `/scrape-companies` (on every run, for every `companies.json`
entry with `"ats": "greenhouse"`).

## Tests

    bun install
    bun test
```

- [ ] **Step 9: Copy the test CLI-runner helper**

Create `.agents/ats/greenhouse-ats/cli/tests/helpers.ts` — identical to `linkedin-search/cli/tests/helpers.ts`:

```typescript
import { join } from "path";

const CLI_PATH = join(import.meta.dir, "../src/cli.ts");

export interface CLIResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export async function runCLI(args: string[]): Promise<CLIResult> {
  const proc = Bun.spawn(["bun", "run", CLI_PATH, ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);

  return { stdout: stdout.trim(), stderr: stderr.trim(), exitCode };
}

export function parseJSON<T = unknown>(result: CLIResult): T {
  if (result.exitCode !== 0) {
    throw new Error(`CLI exited with code ${result.exitCode}. stderr: ${result.stderr}`);
  }
  try {
    return JSON.parse(result.stdout) as T;
  } catch {
    throw new Error(`Failed to parse JSON. stdout: ${result.stdout}\nstderr: ${result.stderr}`);
  }
}
```

- [ ] **Step 10: Write the backoff test**

Create `.agents/ats/greenhouse-ats/cli/tests/backoff.test.ts`:

```typescript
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
      () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
    ]);
    const result = await fetchJSON<{ ok: boolean }>("https://boards-api.greenhouse.io/v1/boards/x/jobs");
    expect(result?.ok).toBe(true);
    expect(state.calls).toBe(2);
  });

  test("returns null on a 404 without retrying", async () => {
    const state = stubFetch([() => new Response("", { status: 404 })]);
    const result = await fetchJSON("https://boards-api.greenhouse.io/v1/boards/x/jobs");
    expect(result).toBeNull();
    expect(state.calls).toBe(1);
  });

  test("gives up after the initial attempt plus six retries on persistent 5xx", async () => {
    instantTimers();
    const state = stubFetch([() => new Response("", { status: 500 })]);
    await expect(fetchJSON("https://boards-api.greenhouse.io/v1/boards/x/jobs")).rejects.toThrow(/500/);
    expect(state.calls).toBe(7);
  });
});
```

- [ ] **Step 11: Write the search field-mapping test**

Create `.agents/ats/greenhouse-ats/cli/tests/search.test.ts`:

```typescript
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
```

- [ ] **Step 12: Write the detail test**

Create `.agents/ats/greenhouse-ats/cli/tests/detail.test.ts`:

```typescript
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

  test("404 (null job) exits 1 with NOT_FOUND", async () => {
    globalThis.fetch = (async () => new Response("", { status: 404 })) as typeof fetch;
    const code = await runDetail({ id: "999", company: "acme", companyName: "Acme Corp", format: "json" });
    expect(code).toBe(1);
  });
});
```

- [ ] **Step 13: Write the CLI flag-validation test**

Create `.agents/ats/greenhouse-ats/cli/tests/cli-flag-validation.test.ts`:

```typescript
import { describe, test, expect } from "bun:test";
import { runCLI } from "./helpers";

function parsedStderr(stderr: string): { error?: string; code?: string } {
  try {
    return JSON.parse(stderr);
  } catch {
    return {};
  }
}

describe("greenhouse-ats CLI flag validation", () => {
  test("search without --company exits 1 with NO_COMPANY", async () => {
    const result = await runCLI(["search", "--company-name", "Acme"]);
    expect(result.exitCode).toBe(1);
    expect(parsedStderr(result.stderr).code).toBe("NO_COMPANY");
  });

  test("search without --company-name exits 1 with NO_COMPANY_NAME", async () => {
    const result = await runCLI(["search", "--company", "acme"]);
    expect(result.exitCode).toBe(1);
    expect(parsedStderr(result.stderr).code).toBe("NO_COMPANY_NAME");
  });

  test("detail without an id exits 1 with NO_ID", async () => {
    const result = await runCLI(["detail", "--company", "acme", "--company-name", "Acme"]);
    expect(result.exitCode).toBe(1);
    expect(parsedStderr(result.stderr).code).toBe("NO_ID");
  });

  test("unknown flag exits 1 with UNKNOWN_FLAG", async () => {
    const result = await runCLI(["search", "--company", "acme", "--company-name", "Acme", "--bogus", "x"]);
    expect(result.exitCode).toBe(1);
    expect(parsedStderr(result.stderr).code).toBe("UNKNOWN_FLAG");
  });

  test("--help prints usage and exits 0", async () => {
    const result = await runCLI(["search", "--help"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("USAGE");
  });
});
```

- [ ] **Step 14: Install, typecheck, and run tests**

```bash
cd .agents/ats/greenhouse-ats/cli && bun install && bun run typecheck && bun test
```

Expected: `typecheck` reports no errors; all tests pass (backoff: 3, search: 4, detail: 2, flag-validation: 5).

- [ ] **Step 15: Commit**

```bash
cd /Users/tiago/Documents/Private/ai-job-search
git add .agents/ats/greenhouse-ats
git commit -m "feat: add greenhouse-ats CLI adapter"
```

---

## Task 3: Lever ATS adapter

Lever's [Postings API](https://github.com/lever/postings-api) is public, unauthenticated, and returns a bare array rather than a wrapped object — the one structural divergence from Greenhouse.

**Files:**
- Create: `.agents/ats/lever-ats/api-reference.md`
- Create: `.agents/ats/lever-ats/cli/package.json`
- Create: `.agents/ats/lever-ats/cli/tsconfig.json`
- Create: `.agents/ats/lever-ats/cli/README.md`
- Create: `.agents/ats/lever-ats/cli/src/cli.ts`
- Create: `.agents/ats/lever-ats/cli/src/helpers.ts`
- Create: `.agents/ats/lever-ats/cli/src/commands/search.ts`
- Create: `.agents/ats/lever-ats/cli/src/commands/detail.ts`
- Test: `.agents/ats/lever-ats/cli/tests/helpers.ts`
- Test: `.agents/ats/lever-ats/cli/tests/backoff.test.ts`
- Test: `.agents/ats/lever-ats/cli/tests/search.test.ts`
- Test: `.agents/ats/lever-ats/cli/tests/detail.test.ts`
- Test: `.agents/ats/lever-ats/cli/tests/cli-flag-validation.test.ts`

**Interfaces:**
- Consumes: nothing (structurally independent of Task 2; same contract, not shared code).
- Produces: `bun run .agents/ats/lever-ats/cli/src/cli.ts search --company <site> --company-name <name> [--format json|table|plain] [--limit N]` and `... detail <id> --company <site> --company-name <name> [--format json|plain]`. Same output shape as Task 2.

- [ ] **Step 1: Write the API reference doc**

Create `.agents/ats/lever-ats/api-reference.md`:

```markdown
# Lever Postings API — reference

Public, unauthenticated JSON API.

## Search (list a company's open postings)

    GET https://api.lever.co/v0/postings/{site}?mode=json

`{site}` is the slug in the company's `jobs.lever.co/<site>` URL. Response
is a **bare JSON array**, not wrapped in an object:

```json
[
  {
    "id": "abcd1234-uuid",
    "text": "Software Engineer",
    "categories": { "location": "Copenhagen", "team": "Engineering", "commitment": "Full-time" },
    "descriptionPlain": "...",
    "hostedUrl": "https://jobs.lever.co/acme/abcd1234-uuid",
    "createdAt": 1690000000000
  }
]
```

`createdAt` is epoch milliseconds.

## Detail (single posting)

    GET https://api.lever.co/v0/postings/{site}/{id}?mode=json

Returns one posting object in the same shape as an array item above (not
wrapped, not an array).

## Quirks

- No field carries the company's display name — same `--company-name` flag
  pattern as `greenhouse-ats`.
- `categories.location` is absent (not merely empty) on some postings —
  treat as `null`, not an empty string.
- An unknown `{site}` returns an empty array `[]` with HTTP 200, not a 404.
```

- [ ] **Step 2: Write `package.json`**

```json
{
  "name": "lever-ats-cli",
  "version": "1.0.0",
  "description": "CLI for fetching a company's open postings from Lever's public Postings API — no authentication, zero runtime dependencies.",
  "type": "module",
  "main": "src/cli.ts",
  "bin": { "lever-ats": "src/cli.ts" },
  "scripts": {
    "start": "bun run src/cli.ts",
    "test": "bun test --timeout 30000",
    "typecheck": "tsc --noEmit"
  },
  "dependencies": {},
  "devDependencies": { "typescript": "^5.4.0", "@types/bun": "1.3.14" }
}
```

- [ ] **Step 3: Write `tsconfig.json`** — identical to Task 2 Step 3.

- [ ] **Step 4: Write `src/helpers.ts`**

```typescript
// Data source: Lever's public Postings API. No authentication required.
// See ../api-reference.md for the endpoint shapes.

export function postingsUrl(site: string): string {
  return `https://api.lever.co/v0/postings/${encodeURIComponent(site)}?mode=json`
}

export function postingUrl(site: string, id: string): string {
  return `https://api.lever.co/v0/postings/${encodeURIComponent(site)}/${encodeURIComponent(id)}?mode=json`
}

export function writeError(error: string, code: string): void {
  process.stderr.write(JSON.stringify({ error, code }) + "\n")
}

const UA = "Mozilla/5.0 (compatible; lever-ats-cli/1.0)"

/** Fetch JSON with exponential backoff on 429/5xx. Returns null on a 404. */
export async function fetchJSON<T>(url: string): Promise<T | null> {
  const maxRetries = 6
  let delay = 500
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const response = await fetch(url, {
      headers: { "User-Agent": UA, Accept: "application/json" },
      signal: AbortSignal.timeout(15000),
    })
    if (response.status === 429 || response.status >= 500) {
      if (attempt === maxRetries) throw new Error(`Request failed: ${response.status} ${response.statusText}`)
      const jitter = Math.floor(Math.random() * 500)
      await new Promise((r) => setTimeout(r, delay + jitter))
      delay = Math.min(delay * 2, 8000)
      continue
    }
    if (response.status === 404) return null
    if (!response.ok) throw new Error(`Request failed: ${response.status} ${response.statusText}`)
    return (await response.json()) as T
  }
  throw new Error("Request failed after max retries")
}

export interface LeverPosting {
  id: string
  text: string
  categories: { location?: string | null; team?: string | null; commitment?: string | null } | null
  hostedUrl: string
  createdAt: number
}

export interface Posting {
  id: string
  title: string
  company: string
  location: string | null
  date: string | null
  url: string
}

export function toPosting(job: LeverPosting, companyName: string): Posting {
  return {
    id: job.id,
    title: job.text,
    company: companyName,
    location: job.categories?.location ?? null,
    date: job.createdAt ? new Date(job.createdAt).toISOString().slice(0, 10) : null,
    url: job.hostedUrl,
  }
}
```

- [ ] **Step 5: Write `src/commands/search.ts`**

```typescript
import { postingsUrl, fetchJSON, toPosting, writeError, type LeverPosting, type Posting } from "../helpers.js"

export interface SearchOpts {
  company: string
  companyName: string
  limit?: number
  format: "json" | "table" | "plain"
}

function renderTable(postings: Posting[]): string {
  if (postings.length === 0) return "No results."
  const rows = postings.map((p) => {
    const title = p.title.slice(0, 42).padEnd(42)
    const loc = (p.location || "—").slice(0, 24).padEnd(24)
    const date = p.date || "—"
    return `${p.id.slice(0, 11).padEnd(11)} ${title} ${loc} ${date}`
  })
  const header = "ID".padEnd(11) + " " + "TITLE".padEnd(42) + " " + "LOCATION".padEnd(24) + " DATE"
  return [header, "-".repeat(header.length), ...rows].join("\n")
}

export async function runSearch(opts: SearchOpts): Promise<number> {
  try {
    const jobs = (await fetchJSON<LeverPosting[]>(postingsUrl(opts.company))) ?? []
    let postings = jobs.map((j) => toPosting(j, opts.companyName))
    if (opts.limit !== undefined && opts.limit >= 0) postings = postings.slice(0, opts.limit)

    if (opts.format === "table") {
      process.stdout.write(renderTable(postings) + "\n")
    } else if (opts.format === "plain") {
      process.stdout.write(
        postings.map((p) => `${p.title}\n  ${p.company} · ${p.location || "—"} · ${p.date || "—"}\n  id: ${p.id}\n  ${p.url}`).join("\n\n") + "\n",
      )
    } else {
      process.stdout.write(JSON.stringify({ meta: { count: postings.length, page: 1 }, results: postings }, null, 2) + "\n")
    }
    return 0
  } catch (e) {
    writeError(e instanceof Error ? e.message : String(e), "SEARCH_FAILED")
    return 1
  }
}
```

- [ ] **Step 6: Write `src/commands/detail.ts`**

```typescript
import { fetchJSON, postingUrl, toPosting, writeError, type LeverPosting } from "../helpers.js"

export interface DetailOpts {
  id: string
  company: string
  companyName: string
  format: "json" | "plain"
}

interface LeverPostingDetail extends LeverPosting {
  descriptionPlain?: string
}

export async function runDetail(opts: DetailOpts): Promise<number> {
  try {
    const job = await fetchJSON<LeverPostingDetail>(postingUrl(opts.company, opts.id))
    if (!job) {
      writeError(`no posting found for id "${opts.id}" on site "${opts.company}"`, "NOT_FOUND")
      return 1
    }
    const posting = toPosting(job, opts.companyName)
    const description = job.descriptionPlain ?? null

    if (opts.format === "plain") {
      process.stdout.write(`${posting.title}\n${posting.company} · ${posting.location || "—"}\n\n${description || "(no description)"}\n`)
    } else {
      process.stdout.write(JSON.stringify({ ...posting, description }, null, 2) + "\n")
    }
    return 0
  } catch (e) {
    writeError(e instanceof Error ? e.message : String(e), "DETAIL_FAILED")
    return 1
  }
}
```

- [ ] **Step 7: Write `src/cli.ts`**

Same structure as `greenhouse-ats/cli/src/cli.ts` (Task 2 Step 7), with these substitutions: header comment references Lever/`api-reference.md`; `HELP` text says `--company <site>` ("Lever site slug, e.g. \"acme\" (from jobs.lever.co/acme)"); tool name in the banner is `lever-ats-cli`. Copy the file and make exactly those textual substitutions — the flag-parsing, validation, and dispatch logic is identical.

- [ ] **Step 8: Write `README.md`**

```markdown
# lever-ats-cli

Fetches a company's open postings from Lever's public Postings API. No
authentication, zero runtime dependencies. See `../api-reference.md` for
the endpoint shapes this wraps.

## Usage

    bun run src/cli.ts search --company <site> --company-name "<Name>" [--format json|table|plain] [--limit N]
    bun run src/cli.ts detail <id> --company <site> --company-name "<Name>" [--format json|plain]

Invoked by `/add-company` and `/scrape-companies` for every `companies.json`
entry with `"ats": "lever"`.

## Tests

    bun install
    bun test
```

- [ ] **Step 9: Copy the test CLI-runner helper** — identical content to Task 2 Step 9, at `.agents/ats/lever-ats/cli/tests/helpers.ts`.

- [ ] **Step 10: Write the backoff test**

Create `.agents/ats/lever-ats/cli/tests/backoff.test.ts` — identical structure to Task 2 Step 10, with `fetchJSON` imported from `../src/helpers`, request URL `https://api.lever.co/v0/postings/x?mode=json`, and success-case body `JSON.stringify([])` instead of `{ok:true}` (Lever's success shape is an array):

```typescript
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
      () => new Response(JSON.stringify([]), { status: 200 }),
    ]);
    const result = await fetchJSON<unknown[]>("https://api.lever.co/v0/postings/x?mode=json");
    expect(result).toEqual([]);
    expect(state.calls).toBe(2);
  });

  test("returns null on a 404 without retrying", async () => {
    const state = stubFetch([() => new Response("", { status: 404 })]);
    const result = await fetchJSON("https://api.lever.co/v0/postings/x?mode=json");
    expect(result).toBeNull();
    expect(state.calls).toBe(1);
  });

  test("gives up after the initial attempt plus six retries on persistent 5xx", async () => {
    instantTimers();
    const state = stubFetch([() => new Response("", { status: 500 })]);
    await expect(fetchJSON("https://api.lever.co/v0/postings/x?mode=json")).rejects.toThrow(/500/);
    expect(state.calls).toBe(7);
  });
});
```

- [ ] **Step 11: Write the search field-mapping test**

Create `.agents/ats/lever-ats/cli/tests/search.test.ts`:

```typescript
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
```

- [ ] **Step 12: Write the detail test**

Create `.agents/ats/lever-ats/cli/tests/detail.test.ts`:

```typescript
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
  test("passes descriptionPlain through as description", async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          id: "1",
          text: "Engineer",
          categories: { location: "Remote" },
          hostedUrl: "https://jobs.lever.co/acme/1",
          createdAt: 1690000000000,
          descriptionPlain: "Build things.",
        }),
        { status: 200 },
      )) as typeof fetch;
    const out = captureStdout();
    const code = await runDetail({ id: "1", company: "acme", companyName: "Acme Corp", format: "json" });
    expect(code).toBe(0);
    expect(JSON.parse(out.text).description).toBe("Build things.");
  });

  test("404 (null posting) exits 1 with NOT_FOUND", async () => {
    globalThis.fetch = (async () => new Response("", { status: 404 })) as typeof fetch;
    const code = await runDetail({ id: "999", company: "acme", companyName: "Acme Corp", format: "json" });
    expect(code).toBe(1);
  });
});
```

- [ ] **Step 13: Write the CLI flag-validation test**

Create `.agents/ats/lever-ats/cli/tests/cli-flag-validation.test.ts` — identical structure to Task 2 Step 13, `import { runCLI } from "./helpers"`, same five tests (`NO_COMPANY`, `NO_COMPANY_NAME`, `NO_ID`, `UNKNOWN_FLAG`, `--help`).

- [ ] **Step 14: Install, typecheck, and run tests**

```bash
cd .agents/ats/lever-ats/cli && bun install && bun run typecheck && bun test
```

Expected: all pass, same counts as Task 2 Step 14.

- [ ] **Step 15: Commit**

```bash
cd /Users/tiago/Documents/Private/ai-job-search
git add .agents/ats/lever-ats
git commit -m "feat: add lever-ats CLI adapter"
```

---

## Task 4: Ashby ATS adapter

Ashby's public [Job Board API](https://developers.ashbyhq.com/reference/jobpostingapi) returns every posting's full description inline in the list response — there is no separate single-posting endpoint, so `detail` re-fetches the board and filters, a documented quirk rather than an extra request-shape to design around.

**Files:**
- Create: `.agents/ats/ashby-ats/api-reference.md`
- Create: `.agents/ats/ashby-ats/cli/package.json`
- Create: `.agents/ats/ashby-ats/cli/tsconfig.json`
- Create: `.agents/ats/ashby-ats/cli/README.md`
- Create: `.agents/ats/ashby-ats/cli/src/cli.ts`
- Create: `.agents/ats/ashby-ats/cli/src/helpers.ts`
- Create: `.agents/ats/ashby-ats/cli/src/commands/search.ts`
- Create: `.agents/ats/ashby-ats/cli/src/commands/detail.ts`
- Test: `.agents/ats/ashby-ats/cli/tests/helpers.ts`
- Test: `.agents/ats/ashby-ats/cli/tests/backoff.test.ts`
- Test: `.agents/ats/ashby-ats/cli/tests/search.test.ts`
- Test: `.agents/ats/ashby-ats/cli/tests/detail.test.ts`
- Test: `.agents/ats/ashby-ats/cli/tests/cli-flag-validation.test.ts`

**Interfaces:**
- Consumes: nothing (structurally independent of Tasks 2–3).
- Produces: `bun run .agents/ats/ashby-ats/cli/src/cli.ts search --company <board_name> --company-name <name> [--format json|table|plain] [--limit N]` and `... detail <id> --company <board_name> --company-name <name> [--format json|plain]`. Same output shape as Tasks 2–3.

- [ ] **Step 1: Write the API reference doc**

Create `.agents/ats/ashby-ats/api-reference.md`:

```markdown
# Ashby Job Board API — reference

Public, unauthenticated JSON API.

## Search (list a company's open postings)

    GET https://api.ashbyhq.com/posting-api/job-board/{board_name}?includeCompensation=false

`{board_name}` is the slug in the company's `jobs.ashbyhq.com/<board_name>`
URL.

```json
{
  "jobs": [
    {
      "id": "a1b2c3d4",
      "title": "Software Engineer",
      "location": "Remote",
      "department": "Engineering",
      "publishedAt": "2026-01-01T00:00:00.000Z",
      "jobUrl": "https://jobs.ashbyhq.com/acme/a1b2c3d4",
      "descriptionHtml": "<p>...</p>"
    }
  ]
}
```

## Detail (single posting)

Ashby's public API has **no separate single-posting endpoint** — the list
response above already includes `descriptionHtml` per job. `detail` fetches
the same board-list endpoint and filters client-side to the matching `id`.
This costs the same one request as a dedicated endpoint would, at the price
of discarding the rest of the list.

## Quirks

- No field carries the company's display name — same `--company-name` flag
  pattern as the other adapters.
- `location` is a free-text string (not an object like Greenhouse's), and is
  absent on some postings — treat as `null`.
- An unknown `{board_name}` returns HTTP 404 (unlike Greenhouse/Lever, which
  return an empty success body) — mapped to a `NOT_FOUND`-flavored empty
  result the same way a 404 is handled elsewhere: `fetchJSON` returns `null`,
  and `search`/`detail` treat that as "zero postings," not a crash.
```

- [ ] **Step 2: Write `package.json`**

```json
{
  "name": "ashby-ats-cli",
  "version": "1.0.0",
  "description": "CLI for fetching a company's open postings from Ashby's public Job Board API — no authentication, zero runtime dependencies.",
  "type": "module",
  "main": "src/cli.ts",
  "bin": { "ashby-ats": "src/cli.ts" },
  "scripts": {
    "start": "bun run src/cli.ts",
    "test": "bun test --timeout 30000",
    "typecheck": "tsc --noEmit"
  },
  "dependencies": {},
  "devDependencies": { "typescript": "^5.4.0", "@types/bun": "1.3.14" }
}
```

- [ ] **Step 3: Write `tsconfig.json`** — identical to Task 2 Step 3.

- [ ] **Step 4: Write `src/helpers.ts`**

```typescript
// Data source: Ashby's public Job Board API. No authentication required.
// See ../api-reference.md for the endpoint shapes and the single-endpoint
// "detail" quirk.

export function boardUrl(boardName: string): string {
  return `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(boardName)}?includeCompensation=false`
}

export function writeError(error: string, code: string): void {
  process.stderr.write(JSON.stringify({ error, code }) + "\n")
}

const UA = "Mozilla/5.0 (compatible; ashby-ats-cli/1.0)"

/** Fetch JSON with exponential backoff on 429/5xx. Returns null on a 404. */
export async function fetchJSON<T>(url: string): Promise<T | null> {
  const maxRetries = 6
  let delay = 500
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const response = await fetch(url, {
      headers: { "User-Agent": UA, Accept: "application/json" },
      signal: AbortSignal.timeout(15000),
    })
    if (response.status === 429 || response.status >= 500) {
      if (attempt === maxRetries) throw new Error(`Request failed: ${response.status} ${response.statusText}`)
      const jitter = Math.floor(Math.random() * 500)
      await new Promise((r) => setTimeout(r, delay + jitter))
      delay = Math.min(delay * 2, 8000)
      continue
    }
    if (response.status === 404) return null
    if (!response.ok) throw new Error(`Request failed: ${response.status} ${response.statusText}`)
    return (await response.json()) as T
  }
  throw new Error("Request failed after max retries")
}

export interface AshbyJob {
  id: string
  title: string
  location: string | null
  publishedAt: string
  jobUrl: string
  descriptionHtml?: string
}

export interface AshbyBoard {
  jobs: AshbyJob[]
}

export interface Posting {
  id: string
  title: string
  company: string
  location: string | null
  date: string | null
  url: string
}

export function toPosting(job: AshbyJob, companyName: string): Posting {
  return {
    id: job.id,
    title: job.title,
    company: companyName,
    location: job.location ?? null,
    date: job.publishedAt ? job.publishedAt.slice(0, 10) : null,
    url: job.jobUrl,
  }
}
```

- [ ] **Step 5: Write `src/commands/search.ts`**

```typescript
import { boardUrl, fetchJSON, toPosting, writeError, type AshbyBoard, type Posting } from "../helpers.js"

export interface SearchOpts {
  company: string
  companyName: string
  limit?: number
  format: "json" | "table" | "plain"
}

function renderTable(postings: Posting[]): string {
  if (postings.length === 0) return "No results."
  const rows = postings.map((p) => {
    const title = p.title.slice(0, 42).padEnd(42)
    const loc = (p.location || "—").slice(0, 24).padEnd(24)
    const date = p.date || "—"
    return `${p.id.slice(0, 11).padEnd(11)} ${title} ${loc} ${date}`
  })
  const header = "ID".padEnd(11) + " " + "TITLE".padEnd(42) + " " + "LOCATION".padEnd(24) + " DATE"
  return [header, "-".repeat(header.length), ...rows].join("\n")
}

export async function runSearch(opts: SearchOpts): Promise<number> {
  try {
    const board = await fetchJSON<AshbyBoard>(boardUrl(opts.company))
    let postings = (board?.jobs ?? []).map((j) => toPosting(j, opts.companyName))
    if (opts.limit !== undefined && opts.limit >= 0) postings = postings.slice(0, opts.limit)

    if (opts.format === "table") {
      process.stdout.write(renderTable(postings) + "\n")
    } else if (opts.format === "plain") {
      process.stdout.write(
        postings.map((p) => `${p.title}\n  ${p.company} · ${p.location || "—"} · ${p.date || "—"}\n  id: ${p.id}\n  ${p.url}`).join("\n\n") + "\n",
      )
    } else {
      process.stdout.write(JSON.stringify({ meta: { count: postings.length, page: 1 }, results: postings }, null, 2) + "\n")
    }
    return 0
  } catch (e) {
    writeError(e instanceof Error ? e.message : String(e), "SEARCH_FAILED")
    return 1
  }
}
```

- [ ] **Step 6: Write `src/commands/detail.ts`**

```typescript
import { boardUrl, fetchJSON, toPosting, writeError, type AshbyBoard } from "../helpers.js"

export interface DetailOpts {
  id: string
  company: string
  companyName: string
  format: "json" | "plain"
}

export async function runDetail(opts: DetailOpts): Promise<number> {
  try {
    // No dedicated single-posting endpoint — fetch the board list and filter
    // to the matching id (see api-reference.md "Detail" section).
    const board = await fetchJSON<AshbyBoard>(boardUrl(opts.company))
    const job = board?.jobs.find((j) => j.id === opts.id)
    if (!job) {
      writeError(`no posting found for id "${opts.id}" on board "${opts.company}"`, "NOT_FOUND")
      return 1
    }
    const posting = toPosting(job, opts.companyName)
    const description = job.descriptionHtml
      ? job.descriptionHtml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()
      : null

    if (opts.format === "plain") {
      process.stdout.write(`${posting.title}\n${posting.company} · ${posting.location || "—"}\n\n${description || "(no description)"}\n`)
    } else {
      process.stdout.write(JSON.stringify({ ...posting, description }, null, 2) + "\n")
    }
    return 0
  } catch (e) {
    writeError(e instanceof Error ? e.message : String(e), "DETAIL_FAILED")
    return 1
  }
}
```

- [ ] **Step 7: Write `src/cli.ts`**

Same structure as Task 2 Step 7, with substitutions: header comment references Ashby/`api-reference.md`; `HELP` text says `--company <board_name>` ("Ashby job-board name, e.g. \"acme\" (from jobs.ashbyhq.com/acme)"); tool name `ashby-ats-cli`. Same flag set (`company`, `company-name`, `limit`, `format`, `help`/`h` for search; `company`, `company-name`, `format`, `help`/`h` for detail) and identical validation/dispatch logic.

- [ ] **Step 8: Write `README.md`**

```markdown
# ashby-ats-cli

Fetches a company's open postings from Ashby's public Job Board API. No
authentication, zero runtime dependencies. `detail` re-fetches the board
list and filters (Ashby has no dedicated single-posting endpoint — see
`../api-reference.md`).

## Usage

    bun run src/cli.ts search --company <board_name> --company-name "<Name>" [--format json|table|plain] [--limit N]
    bun run src/cli.ts detail <id> --company <board_name> --company-name "<Name>" [--format json|plain]

Invoked by `/add-company` and `/scrape-companies` for every `companies.json`
entry with `"ats": "ashby"`.

## Tests

    bun install
    bun test
```

- [ ] **Step 9: Copy the test CLI-runner helper** — identical content to Task 2 Step 9, at `.agents/ats/ashby-ats/cli/tests/helpers.ts`.

- [ ] **Step 10: Write the backoff test**

Create `.agents/ats/ashby-ats/cli/tests/backoff.test.ts` — same structure as Task 2 Step 10, request URL `https://api.ashbyhq.com/posting-api/job-board/x?includeCompensation=false`, success body `JSON.stringify({ jobs: [] })`.

```typescript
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
```

- [ ] **Step 11: Write the search field-mapping test**

Create `.agents/ats/ashby-ats/cli/tests/search.test.ts`:

```typescript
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
```

- [ ] **Step 12: Write the detail test**

Create `.agents/ats/ashby-ats/cli/tests/detail.test.ts`:

```typescript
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

  test("id not present in the board list exits 1 with NOT_FOUND", async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({ jobs: [] }), { status: 200 })) as typeof fetch;
    const code = await runDetail({ id: "999", company: "acme", companyName: "Acme Corp", format: "json" });
    expect(code).toBe(1);
  });
});
```

- [ ] **Step 13: Write the CLI flag-validation test**

Create `.agents/ats/ashby-ats/cli/tests/cli-flag-validation.test.ts` — identical structure to Task 2 Step 13.

- [ ] **Step 14: Install, typecheck, and run tests**

```bash
cd .agents/ats/ashby-ats/cli && bun install && bun run typecheck && bun test
```

- [ ] **Step 15: Commit**

```bash
cd /Users/tiago/Documents/Private/ai-job-search
git add .agents/ats/ashby-ats
git commit -m "feat: add ashby-ats CLI adapter"
```

---

## Task 5: Workday ATS adapter

Workday's CXS (Career Experience Site) API is per-tenant and POST-based, and its subdomain carries a numeric shard suffix (e.g. `acme.wd5`) that a plain company name cannot derive — the spec flagged this adapter as the one most likely to need real-world correction. This task's field mappings come from Workday's publicly observable request/response shape (used by every company's own careers site in a browser network tab); **Step 15 (manual live verification) is mandatory before this adapter is considered done**, mirroring `/add-portal`'s own "never register unverified" rule.

**Files:**
- Create: `.agents/ats/workday-ats/api-reference.md`
- Create: `.agents/ats/workday-ats/cli/package.json`
- Create: `.agents/ats/workday-ats/cli/tsconfig.json`
- Create: `.agents/ats/workday-ats/cli/README.md`
- Create: `.agents/ats/workday-ats/cli/src/cli.ts`
- Create: `.agents/ats/workday-ats/cli/src/helpers.ts`
- Create: `.agents/ats/workday-ats/cli/src/commands/search.ts`
- Create: `.agents/ats/workday-ats/cli/src/commands/detail.ts`
- Test: `.agents/ats/workday-ats/cli/tests/helpers.ts`
- Test: `.agents/ats/workday-ats/cli/tests/backoff.test.ts`
- Test: `.agents/ats/workday-ats/cli/tests/tenant-parsing.test.ts`
- Test: `.agents/ats/workday-ats/cli/tests/search.test.ts`
- Test: `.agents/ats/workday-ats/cli/tests/detail.test.ts`
- Test: `.agents/ats/workday-ats/cli/tests/cli-flag-validation.test.ts`

**Interfaces:**
- Consumes: nothing (structurally independent of Tasks 2–4).
- Produces: `bun run .agents/ats/workday-ats/cli/src/cli.ts search --tenant <host_prefix> --site <site_slug> --company-name <name> [--format json|table|plain] [--limit N]` and `... detail <id> --tenant <host_prefix> --site <site_slug> --company-name <name> [--format json|plain]`. Same output shape as Tasks 2–4, except `date` is always `null` (Workday exposes only relative text like "Posted 3 Days Ago", not an absolute date — documented, not a bug).

- [ ] **Step 1: Write the API reference doc**

Create `.agents/ats/workday-ats/api-reference.md`:

```markdown
# Workday CXS (Career Experience Site) API — reference

Public, unauthenticated, **POST-based** JSON API, one namespace per
company tenant. The most fragile of the four adapters — verify against a
real tenant before trusting this in production (see the cli README).

## Identifying a tenant and site

A company's Workday careers URL looks like:

    https://acme.wd5.myworkdayjobs.com/en-US/External

- **`{tenant}`** (the `--tenant` flag) is the full host prefix, `acme.wd5` —
  keep the `.wd5` shard suffix, it varies per company and is not guessable
  from the company name alone.
- **`{site}`** (the `--site` flag) is the path segment after the locale,
  `External` above (other companies use `Careers`, `Workday_Careers`, etc.
  — read it off the company's own careers URL).
- The CXS API path uses the tenant **without** its `.wdN` suffix. The
  adapter derives this bare form from `--tenant` by stripping a trailing
  `.wd\d+`; if the pattern doesn't match, it uses `--tenant` verbatim
  (falls back gracefully rather than erroring, since a small number of
  legacy tenants omit the shard suffix from their hostname).

## Search (list a company's open postings)

    POST https://{tenant}.myworkdayjobs.com/wday/cxs/{bare_tenant}/{site}/jobs
    Content-Type: application/json

    {"appliedFacets": {}, "limit": 20, "offset": 0, "searchText": ""}

```json
{
  "total": 1,
  "jobPostings": [
    {
      "title": "Software Engineer",
      "externalPath": "/job/Remote/Software-Engineer_R-12345",
      "locationsText": "Remote",
      "postedOn": "Posted 3 Days Ago",
      "bulletFields": ["R-12345"]
    }
  ]
}
```

## Detail (single posting)

    GET https://{tenant}.myworkdayjobs.com/wday/cxs/{bare_tenant}/{site}{externalPath}

Returns a richer object for the one posting, including a `jobDescription`
HTML field.

## Quirks

- **No absolute posting date.** `postedOn` is relative text ("Posted Today",
  "Posted 3 Days Ago") — the adapter maps `date` to `null` rather than
  guess-parsing a relative string into a real date, per the portal-skill
  contract's "missing values are null, never omitted" rule.
- **No numeric/opaque id field.** `bulletFields[0]` is normally the
  requisition ID (e.g. `"R-12345"`) and is used as `id`; if a posting has an
  empty `bulletFields`, `externalPath` itself is used as `id` instead (it is
  always unique per posting) so `id` is never null.
- **Pagination** uses `offset`/`limit` in the POST body, not a page number —
  `search`'s own `--limit` flag is applied client-side on top, same as
  every other adapter, but the CLI always requests `limit: 20` from Workday
  itself per call (raising this is unnecessary for how `/scrape-companies`
  uses the adapter, and keeps each call small).
- The exact `{site}` slug and whether the tenant subdomain needs `.wdN` at
  all **varies per company** and is exactly the kind of thing that only
  becomes certain by testing against a real tenant — see the cli README's
  live-verification step.
```

- [ ] **Step 2: Write `package.json`**

```json
{
  "name": "workday-ats-cli",
  "version": "1.0.0",
  "description": "CLI for fetching a company's open postings from a Workday tenant's public CXS API — no authentication, zero runtime dependencies.",
  "type": "module",
  "main": "src/cli.ts",
  "bin": { "workday-ats": "src/cli.ts" },
  "scripts": {
    "start": "bun run src/cli.ts",
    "test": "bun test --timeout 30000",
    "typecheck": "tsc --noEmit"
  },
  "dependencies": {},
  "devDependencies": { "typescript": "^5.4.0", "@types/bun": "1.3.14" }
}
```

- [ ] **Step 3: Write `tsconfig.json`** — identical to Task 2 Step 3.

- [ ] **Step 4: Write `src/helpers.ts`**

```typescript
// Data source: a Workday tenant's public CXS API. No authentication
// required. See ../api-reference.md for the endpoint shapes, the tenant/
// site identification rules, and the documented quirks (no absolute date,
// no plain numeric id).

/** Strip a trailing .wdN shard suffix, e.g. "acme.wd5" -> "acme". Falls
 * back to the input unchanged when the suffix isn't present. */
export function bareTenant(tenant: string): string {
  const m = tenant.match(/^([a-z0-9-]+)\.wd\d+$/i)
  return m ? m[1] : tenant
}

export function jobsUrl(tenant: string, site: string): string {
  return `https://${tenant}.myworkdayjobs.com/wday/cxs/${bareTenant(tenant)}/${encodeURIComponent(site)}/jobs`
}

export function jobDetailUrl(tenant: string, site: string, externalPath: string): string {
  return `https://${tenant}.myworkdayjobs.com/wday/cxs/${bareTenant(tenant)}/${encodeURIComponent(site)}${externalPath}`
}

export function postingPageUrl(tenant: string, site: string, externalPath: string): string {
  return `https://${tenant}.myworkdayjobs.com/en-US/${site}${externalPath}`
}

export function writeError(error: string, code: string): void {
  process.stderr.write(JSON.stringify({ error, code }) + "\n")
}

const UA = "Mozilla/5.0 (compatible; workday-ats-cli/1.0)"

interface FetchInit {
  method?: "GET" | "POST"
  body?: unknown
}

/** Fetch JSON with exponential backoff on 429/5xx. Returns null on a 404. */
export async function fetchJSON<T>(url: string, init?: FetchInit): Promise<T | null> {
  const maxRetries = 6
  let delay = 500
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const response = await fetch(url, {
      method: init?.method ?? "GET",
      headers: { "User-Agent": UA, Accept: "application/json", ...(init?.body ? { "Content-Type": "application/json" } : {}) },
      body: init?.body ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(15000),
    })
    if (response.status === 429 || response.status >= 500) {
      if (attempt === maxRetries) throw new Error(`Request failed: ${response.status} ${response.statusText}`)
      const jitter = Math.floor(Math.random() * 500)
      await new Promise((r) => setTimeout(r, delay + jitter))
      delay = Math.min(delay * 2, 8000)
      continue
    }
    if (response.status === 404) return null
    if (!response.ok) throw new Error(`Request failed: ${response.status} ${response.statusText}`)
    return (await response.json()) as T
  }
  throw new Error("Request failed after max retries")
}

export interface WorkdayJobPosting {
  title: string
  externalPath: string
  locationsText: string | null
  postedOn: string | null
  bulletFields: string[]
}

export interface WorkdayJobsResponse {
  total: number
  jobPostings: WorkdayJobPosting[]
}

export interface Posting {
  id: string
  title: string
  company: string
  location: string | null
  date: string | null
  url: string
}

export function toPosting(job: WorkdayJobPosting, tenant: string, site: string, companyName: string): Posting {
  return {
    id: job.bulletFields?.[0] || job.externalPath,
    title: job.title,
    company: companyName,
    location: job.locationsText ?? null,
    date: null, // Workday exposes only relative text ("Posted 3 Days Ago") - see api-reference.md
    url: postingPageUrl(tenant, site, job.externalPath),
  }
}
```

- [ ] **Step 5: Write `src/commands/search.ts`**

```typescript
import { fetchJSON, jobsUrl, toPosting, writeError, type WorkdayJobsResponse, type Posting } from "../helpers.js"

export interface SearchOpts {
  tenant: string
  site: string
  companyName: string
  limit?: number
  format: "json" | "table" | "plain"
}

function renderTable(postings: Posting[]): string {
  if (postings.length === 0) return "No results."
  const rows = postings.map((p) => {
    const title = p.title.slice(0, 42).padEnd(42)
    const loc = (p.location || "—").slice(0, 24).padEnd(24)
    return `${p.id.slice(0, 11).padEnd(11)} ${title} ${loc}`
  })
  const header = "ID".padEnd(11) + " " + "TITLE".padEnd(42) + " " + "LOCATION"
  return [header, "-".repeat(header.length), ...rows].join("\n")
}

export async function runSearch(opts: SearchOpts): Promise<number> {
  try {
    const response = await fetchJSON<WorkdayJobsResponse>(jobsUrl(opts.tenant, opts.site), {
      method: "POST",
      body: { appliedFacets: {}, limit: 20, offset: 0, searchText: "" },
    })
    let postings = (response?.jobPostings ?? []).map((j) => toPosting(j, opts.tenant, opts.site, opts.companyName))
    if (opts.limit !== undefined && opts.limit >= 0) postings = postings.slice(0, opts.limit)

    if (opts.format === "table") {
      process.stdout.write(renderTable(postings) + "\n")
    } else if (opts.format === "plain") {
      process.stdout.write(postings.map((p) => `${p.title}\n  ${p.company} · ${p.location || "—"}\n  id: ${p.id}\n  ${p.url}`).join("\n\n") + "\n")
    } else {
      process.stdout.write(JSON.stringify({ meta: { count: postings.length, page: 1 }, results: postings }, null, 2) + "\n")
    }
    return 0
  } catch (e) {
    writeError(e instanceof Error ? e.message : String(e), "SEARCH_FAILED")
    return 1
  }
}
```

- [ ] **Step 6: Write `src/commands/detail.ts`**

```typescript
import { fetchJSON, jobDetailUrl, toPosting, writeError, type WorkdayJobPosting } from "../helpers.js"

export interface DetailOpts {
  id: string
  tenant: string
  site: string
  companyName: string
  format: "json" | "plain"
}

interface WorkdayJobDetail extends WorkdayJobPosting {
  jobDescription?: string
}

export async function runDetail(opts: DetailOpts): Promise<number> {
  try {
    // Workday's detail endpoint is addressed by externalPath, not a bare id.
    // /scrape-companies always calls detail with the externalPath it got
    // from search's "id" field (bulletFields[0] falls back to externalPath
    // itself in toPosting, so this is never ambiguous) — reconstruct the
    // path the same way toPosting derives it: a requisition ID doesn't
    // start with "/", a bare externalPath does.
    const externalPath = opts.id.startsWith("/") ? opts.id : null
    if (!externalPath) {
      writeError(
        `workday-ats detail requires the externalPath id (starts with "/"), got "${opts.id}" - pass the "id" field exactly as search returned it`,
        "BAD_ID",
      )
      return 1
    }
    const job = await fetchJSON<WorkdayJobDetail>(jobDetailUrl(opts.tenant, opts.site, externalPath))
    if (!job) {
      writeError(`no posting found for externalPath "${externalPath}" on tenant "${opts.tenant}"`, "NOT_FOUND")
      return 1
    }
    const posting = toPosting(job, opts.tenant, opts.site, opts.companyName)
    const description = job.jobDescription
      ? job.jobDescription.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()
      : null

    if (opts.format === "plain") {
      process.stdout.write(`${posting.title}\n${posting.company} · ${posting.location || "—"}\n\n${description || "(no description)"}\n`)
    } else {
      process.stdout.write(JSON.stringify({ ...posting, description }, null, 2) + "\n")
    }
    return 0
  } catch (e) {
    writeError(e instanceof Error ? e.message : String(e), "DETAIL_FAILED")
    return 1
  }
}
```

Note the quirk this surfaces: when a posting's `bulletFields` is non-empty, `search`'s `id` is a requisition code (e.g. `"R-12345"`), not a path — `detail` cannot look that back up without the path. `/scrape-companies` (Task 7) only calls `detail` for postings it decides are worth a deeper look, and does so using the **same object it got from search**, which still has the full `url`; Task 7's orchestration passes the externalPath (parsed back out of the stored `url`) rather than the bare requisition id. This is documented again in Task 7.

- [ ] **Step 7: Write `src/cli.ts`**

Same overall structure as Task 2 Step 7, with these differences (Workday needs `--tenant`/`--site` instead of a single `--company`):

```typescript
#!/usr/bin/env bun
// CLI for fetching a company's open postings from a Workday tenant's public
// CXS API. No authentication, zero runtime dependencies. See
// ../api-reference.md for endpoint details and the tenant/site rules.

import { runSearch, type SearchOpts } from "./commands/search.js"
import { runDetail, type DetailOpts } from "./commands/detail.js"

interface Flags {
  _: string[]
  [k: string]: string | boolean | string[]
}

function parseFlags(argv: string[]): Flags {
  const flags: Flags = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith("--") || a.startsWith("-")) {
      const key = a.replace(/^-+/, "")
      const next = argv[i + 1]
      if (next === undefined || next.startsWith("-")) {
        flags[key] = true
      } else {
        flags[key] = next
        i++
      }
    } else {
      ;(flags._ as string[]).push(a)
    }
  }
  return flags
}

const HELP = `workday-ats-cli — fetch a company's open postings from a Workday tenant

USAGE
  bun run src/cli.ts search --tenant <host_prefix> --site <site_slug> --company-name <name> [flags]
  bun run src/cli.ts detail <externalPath> --tenant <host_prefix> --site <site_slug> --company-name <name> [--format json|plain]

SEARCH FLAGS
  --tenant <prefix>        Full Workday host prefix, e.g. "acme.wd5" (from acme.wd5.myworkdayjobs.com). REQUIRED.
  --site <slug>            Career site slug, e.g. "External" (from the URL path after the locale). REQUIRED.
  --company-name <name>    Display name to stamp on every result's "company" field. REQUIRED.
  --limit <n>               Cap results emitted (client-side).
  --format <fmt>            json (default) | table | plain.

EXAMPLES
  bun run src/cli.ts search --tenant acme.wd5 --site External --company-name "Acme Corp" --format table
  bun run src/cli.ts detail "/job/Remote/Software-Engineer_R-12345" --tenant acme.wd5 --site External --company-name "Acme Corp" --format plain
`

const KNOWN_FLAGS: Record<string, Set<string>> = {
  search: new Set(["tenant", "site", "company-name", "limit", "format", "help", "h"]),
  detail: new Set(["tenant", "site", "company-name", "format", "help", "h"]),
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2)
  const flags = parseFlags(argv)
  const cmd = (flags._ as string[])[0]

  if (!cmd || flags.help || flags.h) {
    process.stdout.write(HELP)
    return cmd ? 0 : 1
  }

  const knownFlags = KNOWN_FLAGS[cmd]
  if (knownFlags) {
    for (const key of Object.keys(flags)) {
      if (key === "_" || knownFlags.has(key)) continue
      process.stderr.write(JSON.stringify({ error: `unknown flag --${key} for '${cmd}'`, code: "UNKNOWN_FLAG" }) + "\n")
      return 1
    }
  }

  const tenant = typeof flags.tenant === "string" ? flags.tenant : undefined
  const site = typeof flags.site === "string" ? flags.site : undefined
  const companyName = typeof flags["company-name"] === "string" ? flags["company-name"] : undefined

  function requireCommon(): string | null {
    if (!tenant) return JSON.stringify({ error: "the --tenant flag is required (e.g. \"acme.wd5\")", code: "NO_TENANT" })
    if (!site) return JSON.stringify({ error: "the --site flag is required (e.g. \"External\")", code: "NO_SITE" })
    if (!companyName) return JSON.stringify({ error: "the --company-name flag is required (display name for results)", code: "NO_COMPANY_NAME" })
    return null
  }

  if (cmd === "search") {
    const err = requireCommon()
    if (err) {
      process.stderr.write(err + "\n")
      return 1
    }
    let limit: number | undefined
    if (flags.limit !== undefined) {
      const v = parseInt(flags.limit as string, 10)
      if (isNaN(v)) {
        process.stderr.write(JSON.stringify({ error: `--limit must be a number, got "${flags.limit}"`, code: "BAD_ARG" }) + "\n")
        return 1
      }
      limit = v
    }
    const fmt = (flags.format as string) || "json"
    const opts: SearchOpts = {
      tenant: tenant!,
      site: site!,
      companyName: companyName!,
      limit,
      format: (["json", "table", "plain"].includes(fmt) ? fmt : "json") as SearchOpts["format"],
    }
    return runSearch(opts)
  }

  if (cmd === "detail") {
    const id = (flags._ as string[])[1]
    if (!id) {
      process.stderr.write(JSON.stringify({ error: "detail requires an <externalPath>", code: "NO_ID" }) + "\n")
      return 1
    }
    const err = requireCommon()
    if (err) {
      process.stderr.write(err + "\n")
      return 1
    }
    const fmt = (flags.format as string) || "json"
    const opts: DetailOpts = { id, tenant: tenant!, site: site!, companyName: companyName!, format: (fmt === "plain" ? "plain" : "json") as DetailOpts["format"] }
    return runDetail(opts)
  }

  process.stderr.write(JSON.stringify({ error: `Unknown command "${cmd}"`, code: "BAD_CMD" }) + "\n")
  return 1
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    process.stderr.write(JSON.stringify({ error: e instanceof Error ? e.message : String(e), code: "INTERNAL_ERROR" }) + "\n")
    process.exit(1)
  })
```

- [ ] **Step 8: Write `README.md`**

```markdown
# workday-ats-cli

Fetches a company's open postings from a Workday tenant's public CXS API.
No authentication, zero runtime dependencies. See `../api-reference.md`.

**This is the most fragile of the four ATS adapters** — Workday's tenant
subdomain shard (`.wd5`, `.wd1`, ...) and career-site slug vary per company
and are not derivable from the company name. Do not trust this adapter for
a new tenant without running the live verification below first.

## Usage

    bun run src/cli.ts search --tenant <host_prefix> --site <site_slug> --company-name "<Name>" [--format json|table|plain] [--limit N]
    bun run src/cli.ts detail <externalPath> --tenant <host_prefix> --site <site_slug> --company-name "<Name>" [--format json|plain]

Invoked by `/add-company` and `/scrape-companies` for every `companies.json`
entry with `"ats": "workday"`.

## Live verification (manual, not part of CI)

1. Find a company you know runs Workday: open its careers page and confirm
   the URL contains `myworkdayjobs.com`. The host prefix before that
   (e.g. `acme.wd5`) is `--tenant`; the path segment after the locale
   (e.g. `External`) is `--site`.
2. Run:
   ```bash
   bun run src/cli.ts search --tenant <tenant> --site <site> --company-name "<Name>" --format table
   ```
3. Verify titles and locations are populated, not empty or garbled.
4. Take one `id` from the results and run `detail "<id>" --tenant ... --site ... --company-name ...`.
   Verify the description is readable text.
5. If either step returns zero results or garbled fields, the tenant/site
   guess is likely wrong — re-check the URL, or the company may sit behind
   a `.wdN` shard this adapter's `bareTenant()` regex doesn't match (rare;
   file a note in this README's Quirks if found).

## Tests

    bun install
    bun test
```

- [ ] **Step 9: Copy the test CLI-runner helper** — identical content to Task 2 Step 9, at `.agents/ats/workday-ats/cli/tests/helpers.ts`.

- [ ] **Step 10: Write the tenant-parsing test**

Create `.agents/ats/workday-ats/cli/tests/tenant-parsing.test.ts`:

```typescript
import { describe, expect, test } from "bun:test";
import { bareTenant, jobsUrl, jobDetailUrl, postingPageUrl } from "../src/helpers";

describe("bareTenant", () => {
  test("strips a numeric .wdN shard suffix", () => {
    expect(bareTenant("acme.wd5")).toBe("acme");
    expect(bareTenant("acme.wd12")).toBe("acme");
  });

  test("falls back to the input unchanged when there's no shard suffix", () => {
    expect(bareTenant("acme")).toBe("acme");
  });
});

describe("URL builders", () => {
  test("jobsUrl uses the full tenant for the host, bare tenant for the path", () => {
    expect(jobsUrl("acme.wd5", "External")).toBe("https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/External/jobs");
  });

  test("jobDetailUrl appends the externalPath to the same base", () => {
    expect(jobDetailUrl("acme.wd5", "External", "/job/Remote/Engineer_R-1")).toBe(
      "https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/External/job/Remote/Engineer_R-1",
    );
  });

  test("postingPageUrl builds the human-facing URL with an en-US locale segment", () => {
    expect(postingPageUrl("acme.wd5", "External", "/job/Remote/Engineer_R-1")).toBe(
      "https://acme.wd5.myworkdayjobs.com/en-US/External/job/Remote/Engineer_R-1",
    );
  });
});
```

- [ ] **Step 11: Write the backoff test**

Create `.agents/ats/workday-ats/cli/tests/backoff.test.ts` — same structure as Task 2 Step 10, but `fetchJSON` takes a second `init` argument; verify the POST body is passed through:

```typescript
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
```

- [ ] **Step 12: Write the search field-mapping test**

Create `.agents/ats/workday-ats/cli/tests/search.test.ts`:

```typescript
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
```

- [ ] **Step 13: Write the detail test**

Create `.agents/ats/workday-ats/cli/tests/detail.test.ts`:

```typescript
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
```

- [ ] **Step 14: Write the CLI flag-validation test**

Create `.agents/ats/workday-ats/cli/tests/cli-flag-validation.test.ts`:

```typescript
import { describe, test, expect } from "bun:test";
import { runCLI } from "./helpers";

function parsedStderr(stderr: string): { error?: string; code?: string } {
  try {
    return JSON.parse(stderr);
  } catch {
    return {};
  }
}

describe("workday-ats CLI flag validation", () => {
  test("search without --tenant exits 1 with NO_TENANT", async () => {
    const result = await runCLI(["search", "--site", "External", "--company-name", "Acme"]);
    expect(result.exitCode).toBe(1);
    expect(parsedStderr(result.stderr).code).toBe("NO_TENANT");
  });

  test("search without --site exits 1 with NO_SITE", async () => {
    const result = await runCLI(["search", "--tenant", "acme.wd5", "--company-name", "Acme"]);
    expect(result.exitCode).toBe(1);
    expect(parsedStderr(result.stderr).code).toBe("NO_SITE");
  });

  test("search without --company-name exits 1 with NO_COMPANY_NAME", async () => {
    const result = await runCLI(["search", "--tenant", "acme.wd5", "--site", "External"]);
    expect(result.exitCode).toBe(1);
    expect(parsedStderr(result.stderr).code).toBe("NO_COMPANY_NAME");
  });

  test("detail without an externalPath exits 1 with NO_ID", async () => {
    const result = await runCLI(["detail", "--tenant", "acme.wd5", "--site", "External", "--company-name", "Acme"]);
    expect(result.exitCode).toBe(1);
    expect(parsedStderr(result.stderr).code).toBe("NO_ID");
  });

  test("unknown flag exits 1 with UNKNOWN_FLAG", async () => {
    const result = await runCLI(["search", "--tenant", "acme.wd5", "--site", "External", "--company-name", "Acme", "--bogus", "x"]);
    expect(result.exitCode).toBe(1);
    expect(parsedStderr(result.stderr).code).toBe("UNKNOWN_FLAG");
  });

  test("--help prints usage and exits 0", async () => {
    const result = await runCLI(["search", "--help"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("USAGE");
  });
});
```

- [ ] **Step 15: Install, typecheck, run tests, then run manual live verification**

```bash
cd .agents/ats/workday-ats/cli && bun install && bun run typecheck && bun test
```

Expected: all fixture tests pass. Then — separately, not part of any automated suite — follow the README's "Live verification" section against one real Workday-powered company careers page (ask the user for one if none is already known; this mirrors `/add-portal`'s own requirement to collect "a realistic test query" from the user before live-testing). Record any adjustment this surfaces (a different locale prefix, an unexpected tenant shard shape) as a follow-up note in `api-reference.md`'s Quirks section before calling this task done.

- [ ] **Step 16: Commit**

```bash
cd /Users/tiago/Documents/Private/ai-job-search
git add .agents/ats/workday-ats
git commit -m "feat: add workday-ats CLI adapter"
```

---

## Task 6: `/add-company` generator command

Parallel to `/add-portal`: interviews the user for a company + careers URL, detects which of the four adapters applies (or falls back to a bespoke recipe), verifies live, and registers the result in `company_scraper/companies.json`.

**Files:**
- Create: `.claude/commands/add-company.md`

**Interfaces:**
- Consumes: the four adapters' `search`/`detail` invocation shapes from Tasks 2–5 (as documented in each README).
- Produces: `company_scraper/companies.json` entries in the schema below, and `company_scraper/recipes/<slug>.md` files for bespoke companies. Task 7 (`/scrape-companies`) reads both.

- [ ] **Step 1: Write the command file**

Create `.claude/commands/add-company.md`:

```markdown
# /add-company - Register a Company for Career-Page Scraping

You are helping the user add a company to their career-page watch list so
`/scrape-companies` can find its open postings on every run. Most companies
run on one of four known ATS (Applicant Tracking System) platforms — this
command detects which, records the board token, and verifies live. A
company on a bespoke in-house career page gets a WebFetch recipe instead.

`$ARGUMENTS` may contain a company name, a careers URL, or nothing.

Follow these steps **in order**.

---

## Step 0: Parse Arguments

- If `$ARGUMENTS` contains `--list`: read `company_scraper/companies.json`
  (empty list if the file doesn't exist yet) and print a table of registered
  companies (name, ats, status, resolved_date). Stop.
- Otherwise: start the interview at Step 1, using anything already given in
  `$ARGUMENTS` (a company name and/or a URL) to skip the matching question.

---

## Step 1: Interview - Company Basics

Ask the user (skip anything already answered by `$ARGUMENTS`):

1. **Company name** - the display name to stamp on every result's `company`
   field (e.g. "Acme Corp").
2. **Careers page URL** - the company's own careers/jobs page (not a portal
   aggregator listing for them - this command is for the company's own site).

---

## Step 2: Detect the ATS

Fetch the careers URL with `WebFetch`. Check, in order:

1. **Direct match** - does the URL itself already point at a known ATS
   domain? `boards.greenhouse.io/<token>` → Greenhouse, `jobs.lever.co/<site>`
   → Lever, `jobs.ashbyhq.com/<board>` → Ashby,
   `<tenant>.myworkdayjobs.com/.../<site>` → Workday.
2. **Redirect** - does the page redirect to one of those domains?
3. **Embedded reference** - does the fetched HTML contain a script tag,
   iframe, or fetch call referencing one of those domains (common when a
   company embeds its ATS board inside its own branded careers page)?

If a match is found, extract the token/site/tenant per that ATS's
`api-reference.md` (read `.agents/ats/<name>/api-reference.md` for the exact
rule - e.g. Workday needs both `--tenant`, the full host prefix including its
`.wdN` shard, and `--site`, the path segment after the locale).

If no match is found, tell the user plainly and ask whether to proceed with
a bespoke recipe (Step 4) or stop here.

---

## Step 3: Register and Verify a Known-ATS Company

1. Run the matching adapter's `search` live:
   ```bash
   bun run .agents/ats/<adapter>-ats/cli/src/cli.ts search --company <token> --company-name "<Name>" --format table
   ```
   (Workday: `--tenant <prefix> --site <site>` instead of `--company <token>`.)
2. **Never register unverified.** Verify results are real: titles are
   populated (not empty or garbled), URLs resolve to the company's ATS
   domain. If zero results but the company clearly has open roles, the
   token/site guess from Step 2 is likely wrong - reconsider before giving up.
3. Take one result's `id` and run `detail` the same way; verify a readable
   description comes back.
4. On success, write (or create) `company_scraper/companies.json`:
   ```json
   {
     "companies": [
       {
         "name": "<Name>",
         "careers_url": "<url>",
         "ats": "<greenhouse|lever|ashby|workday>",
         "token": "<token>",
         "resolved_date": "<today, YYYY-MM-DD>",
         "status": "active"
       }
     ]
   }
   ```
   For Workday, replace `"token"` with `"workday_tenant"` and
   `"workday_site"` (the two flags resolved in Step 2). Preserve every
   existing entry in the file - this is an append (or, if the company's
   `name` already matches case-insensitively, an update-in-place of that
   entry, never a duplicate).

---

## Step 4: Bespoke Recipe (no known ATS matched)

Only on the user's confirmation to proceed (Step 2's fallback):

1. **Check access requirements first, same as `/add-portal` Step 2.4.**
   Fetch `robots.txt`. If the careers page requires login, or robots.txt
   disallows the path, or the page's terms prohibit automated access: tell
   the user plainly. On a restriction the user still wants to proceed with
   personally, the recipe file (next step) must carry a prominent
   personal-use-only warning, worded like `linkedin-search`'s.
2. Investigate the page: identify the field anchors for each posting's
   title, location, posting date (if shown), detail-page URL, and (on the
   detail page) the description. Note whether the listing is static HTML or
   requires JavaScript rendering (WebFetch cannot execute JS - if the
   listing is empty on fetch but populated in a browser, tell the user this
   company cannot be scraped this way and stop).
3. Write `company_scraper/recipes/<company-slug>.md`:
   ```markdown
   # <Company Name> - bespoke career-page recipe

   **Careers URL:** <url>
   **Personal-use warning:** <only if Step 4.1 found a restriction>

   ## Listing page
   <Field anchors: how to find each posting's title/location/date/detail-URL
   in the fetched HTML - exact CSS classes, attributes, or structural
   pattern.>

   ## Detail page
   <How to extract the description from a single posting's page.>

   ## Quirks
   <Anything about this specific page worth recording for `/scrape-companies`
   or a future re-investigation - pagination, rate sensitivity, etc.>
   ```
4. **Test-run it live** the same way a known-ATS registration is verified:
   WebFetch the listing page, apply the recipe's anchors, confirm real
   titles/URLs come back - never register an unverified recipe.
5. On success, write the `company_scraper/companies.json` entry with
   `"ats": "bespoke"` and `"recipe": "company_scraper/recipes/<company-slug>.md"`
   instead of a `token`. `status: "active"`.
6. If the user declines the bespoke path in Step 2, write the entry with
   `"status": "no_ats_detected"` and no `ats`/`token`/`recipe` fields, so
   it's visible in `--list` without `/scrape-companies` trying to query it
   (that skill only dispatches entries whose `status` is `"active"`).

---

## Step 5: Confirm

Present a summary:

> **Company `<Name>` registered.**
>
> - Detected: <ats platform, or "bespoke recipe", or "no ATS detected">
> - Live test: `search` returned <N> postings; `detail` verified on one
>   posting <or: recipe test-run confirmed>
> - Entry written to `company_scraper/companies.json`
>
> `/scrape-companies` will include this company on its next run.
```

- [ ] **Step 2: Lint the new command file**

```bash
python3 tools/lint_skills.py
```

Expected: `OK` — the check only requires the file start with `# /add-company`, which it does.

- [ ] **Step 3: Commit**

```bash
git add .claude/commands/add-company.md
git commit -m "feat: add /add-company generator command"
```

---

## Task 7: `company-scraper` skill (`/scrape-companies`)

The orchestration skill — no command file, same pattern as `/scrape` itself (triggered by the `SKILL.md` description).

**Files:**
- Create: `.claude/skills/company-scraper/SKILL.md`

**Interfaces:**
- Consumes: `company_scraper/companies.json` (Task 6's output shape), the four adapters' `search`/`detail` invocations (Tasks 2–5), bespoke recipes under `company_scraper/recipes/` (Task 6).
- Produces: entries appended to `job_scraper/seen_jobs.json` (the same file `/scrape` writes), tagged `"source": "company"` and `"portal": "company:<name>"`.

- [ ] **Step 1: Write the skill file**

Create `.claude/skills/company-scraper/SKILL.md`:

```markdown
---
name: company-scraper
description: >
  Finds new job postings at companies on your watch list via their own
  career pages (Greenhouse, Lever, Ashby, and Workday adapters, plus
  bespoke recipes for companies added via /add-company). Deduplicates
  across runs and against /scrape's results. Triggers on: scrape
  companies, watch companies, company jobs, career page scrape,
  /scrape-companies
allowed-tools: Read, Write, Edit, Glob, Grep, Bash(bun --version), Bash(bun run .agents/ats/*/cli/src/cli.ts *), WebFetch, Agent, AskUserQuestion
---

# Company Career-Page Scraper

---

## How It Works

This skill fetches current openings from the companies registered in
`company_scraper/companies.json` (via `/add-company`) — either through one
of four known-ATS adapter CLIs in `.agents/ats/`, or via a bespoke WebFetch
recipe for companies on an in-house career page. Results are deduplicated
against `job_scraper/seen_jobs.json` and `job_search_tracker.csv` — the same
state `/scrape` uses — and written back into the same file, so `/rank` and
`/apply` need no changes to pick up a company-sourced posting alongside a
portal-sourced one.

## Invocation

The user triggers this skill by saying things like:
- "Scrape my watched companies"
- "Any new jobs at the companies I'm tracking?"
- "/scrape-companies"

No companies registered yet? Tell the user to run `/add-company` first and
stop - there is nothing to scrape.

---

## Execution Steps

### Step 0: Load State

1. Read `company_scraper/companies.json` (if missing, tell the user to run
   `/add-company` first and stop).
2. Read `job_scraper/seen_jobs.json` (create if missing - `{"seen": {}}`).
3. Read `job_search_tracker.csv` to extract already-applied companies+roles.

### Step 1: Search

For each entry in `companies.json` whose `status` is `"active"`, dispatch in
parallel (use the Agent tool where useful, same as `/scrape` Step 1b):

- **Known-ATS entry** (`ats` is `greenhouse`/`lever`/`ashby`): run
  ```bash
  bun run .agents/ats/<ats>-ats/cli/src/cli.ts search --company <token> --company-name "<name>" --format json
  ```
- **Workday entry**: run
  ```bash
  bun run .agents/ats/workday-ats/cli/src/cli.ts search --tenant <workday_tenant> --site <workday_site> --company-name "<name>" --format json
  ```
- **Bespoke entry** (`ats` is `"bespoke"`): read the recipe at the entry's
  `recipe` path, `WebFetch` the company's `careers_url`, and apply the
  recipe's documented field anchors to extract postings.

Entries with `status` `"broken"` or `"no_ats_detected"` are skipped and
listed in the Step 6 report, never retried silently.

If an adapter call exits non-zero, log the stderr error and continue with
the remaining companies - one company's failure must not abort the run.

### Step 2: Fetch & Parse (detail, promising results only)

Same discipline as `/scrape` Step 2: don't fetch `detail` for every result,
only for postings worth a deeper look (title/location match the profile).

- **Known-ATS entry:** run the adapter's `detail <id> --company ... --company-name ...`
  (Workday: `detail <externalPath> --tenant ... --site ... --company-name ...` -
  use the `id` field exactly as `search` returned it; workday-ats's `detail`
  requires an externalPath, which is exactly what `toPosting` in
  `workday-ats/cli/src/helpers.ts` falls back to as `id` whenever
  `bulletFields` is empty - when `id` is instead a bare requisition code
  like `"R-12345"`, `detail` will reject it, so re-derive the externalPath
  from the result's `url` field instead, e.g. strip the
  `https://<tenant>.myworkdayjobs.com/en-US/<site>` prefix from `url` to
  recover it).
- **Bespoke entry:** WebFetch the posting's detail URL and apply the
  recipe's detail-page extraction rule.

**Store a URL that actually resolves to the posting** - same rule `/scrape`
Step 2 states for listing-page fragments; an ATS adapter's `url` field
always resolves directly, so this mainly matters for bespoke recipes.

For every candidate: skip if the URL or company+title combo already exists
in `seen_jobs.json`; skip if company+role already appears in
`job_search_tracker.csv`.

### Step 2.5: Mass-Posting Detection

Reuse `/scrape`'s Step 2.5 rule verbatim (pattern-matching on this run's
pooled results, not portal-specific): two or more results from the same
company sharing near-identical descriptions differing only in
city/location/title get consolidated into one row noting the spread.

### Step 3: Quick Fit Assessment

Reuse `/scrape`'s Step 3 rule verbatim, including the Language Gate
override from `04-job-evaluation.md`.

### Step 4: Deduplicate & Store

Add ALL fetched postings (new and skipped) to `job_scraper/seen_jobs.json`
using the **same schema `/scrape` Step 4 documents**, with two differences:

- `"portal"`: `"company:<name>"` (parallel to how `/scrape` tags a
  portal-sourced entry with the portal skill's name).
- `"source"`: `"company"` (a third value alongside `/scrape`'s existing
  `"cli"`/`"websearch"`, so a reader of `seen_jobs.json` can always tell
  which mechanism produced an entry).

Every other field (`title`, `company`, `url`, `first_seen`, `deadline`,
`fit`, `status`) follows `/scrape`'s existing rules exactly - this is the
same file, same reader (`/rank`), so there is no second schema to maintain.

Only present postings NOT already in the seen list or tracker.

### Step 4.5: Generate Referral Contact Links (High & Medium Fit Only)

Reuse `/scrape` Step 4.5 verbatim - the same two LinkedIn people-search
links (recruiter/TA path, role/team-peer path), generated identically for a
company-sourced posting.

### Step 4.75: Company Health Check

Per-company analog of `/scrape` Step 4.75, scoped to what this run already
observed (no extra requests):

- **Degraded scan:** for each company dispatched this run, flag it if
  `title` was empty/garbled on every result it returned, or every URL
  failed to resolve to that company's ATS/careers domain.
- **Yield history:** a company that returned postings on a prior run
  (visible via its `"company:<name>"` tag in `seen_jobs.json`) and returns
  zero this run is suspect - the same source worked before.
- **Verdict:** a suspect company is reported with a `health:` line in Step
  6 and offered a `status: "broken"` flip in `companies.json` - only with
  the user's confirmation, never automatically. A company whose whole ATS
  adapter (not just that one company) appears to be failing (multiple
  companies on the same adapter all degraded this run) is called out as
  adapter-level, not company-level, suspicion in the same report.

### Step 5: Present Results

Same table format as `/scrape` Step 5 (fit-sorted table, High-Match
Highlights, Contacts block), plus:

```
skipped (broken/no_ats_detected): <company>, <company>

health: <company> - degraded (title empty on all N results); check company_scraper/companies.json's entry and, for a known-ATS company, .agents/ats/<ats>-ats/api-reference.md for known quirks
health: <company> - yield dropped to zero (returned M postings on a prior run); possible ATS token/site drift
```

After presenting, ask the same follow-up question `/scrape` Step 5 asks:
> "Want me to evaluate any of these in detail? Just give me the number(s)."

If the user picks a number, invoke the **job-application-assistant** skill
workflow, exactly as `/scrape` does.

### Step 6: Update Tracker (Optional)

Same as `/scrape` Step 6 - the tracker row is written by
`job-application-assistant` Step 3b if the user proceeds to apply; this
skill does not write tracker rows itself.

---

## Important Rules

1. **Never fabricate job postings.** Only present postings from actual
   adapter `search`/`detail` output or a verified bespoke-recipe fetch.
2. **Respect deduplication.** Always check `seen_jobs.json` AND
   `job_search_tracker.csv` before presenting.
3. **One company's failure never aborts the run.** Log and continue.
4. **Health checks are bounded and honest.** No extra requests beyond this
   run's own dispatch; a company that could not be evaluated is reported as
   inconclusive, never guessed broken.
5. **The `status` field in `companies.json` is the only thing this skill may
   edit, and only with the user's confirmation** - same discipline as
   `/scrape`'s `enabled` toggle.
6. **Flag distribution patterns, never accuse.** Same wording discipline as
   `/scrape` Step 2.5 - a mass-posting signal describes distribution, not a
   verdict on the employer.
```

- [ ] **Step 2: Lint the new skill file**

```bash
python3 tools/lint_skills.py
```

Expected: `OK` — the `allowed-tools` glob `.agents/ats/*/cli/src/cli.ts` matches the four adapters' `cli.ts` files created in Tasks 2–5, and the frontmatter has non-empty `name`/`description`.

- [ ] **Step 3: Commit**

```bash
git add .claude/skills/company-scraper/SKILL.md
git commit -m "feat: add company-scraper skill (/scrape-companies)"
```

---

## Task 8: End-to-end manual verification

Confirms empirically what the spec claims: `/rank` and `/apply` need zero code changes to consume a company-sourced posting. This is a manual smoke test (not an automated test suite entry), the same kind of "reproduce on the real path" check the repo's own `CONTRIBUTING.md` asks of every claim.

**Files:** none created — this task exercises Tasks 1–7 together.

**Interfaces:**
- Consumes: everything from Tasks 1–7.
- Produces: confidence the pipeline is wired correctly; not code.

- [ ] **Step 1: Run the full CI check suite locally**

```bash
python3 tools/lint_skills.py
python3 tools/security_guards.py
python3 -m unittest discover -s tests -t .
for d in .agents/ats/*/cli; do (cd "$d" && bun install && bun run typecheck && bun test); done
```

Expected: everything passes.

- [ ] **Step 2: Register one real company via `/add-company`**

Inside Claude Code, in the ai-job-search repo:

```
/add-company
```

Pick a company you know runs on a known ATS (check its careers URL for
`boards.greenhouse.io`, `jobs.lever.co`, or `jobs.ashbyhq.com` first — these
three are more reliably guessable than Workday). Follow the interview
through to a verified, registered entry in `company_scraper/companies.json`.

- [ ] **Step 3: Run `/scrape-companies`**

```
/scrape-companies
```

Expected: the company's current postings are fetched, deduplicated, and
presented in a table; `job_scraper/seen_jobs.json` gains entries tagged
`"source": "company"` and `"portal": "company:<name>"`.

- [ ] **Step 4: Confirm `/rank` reads the new entries unmodified**

```
/rank
```

Expected: the company-sourced postings are included in `/rank`'s batch
scoring alongside any portal-sourced ones already in `seen_jobs.json`, with
no error and no special-casing visible in its output — `/rank` was not
touched by this plan, so this step is verifying the claim, not exercising
new code.

- [ ] **Step 5: Run `/scrape-companies` a second time**

Expected: the same company's already-seen postings are correctly excluded
(no duplicate rows), matching `/scrape`'s own dedup behavior on a repeat run.

- [ ] **Step 6: Note any friction in `api-reference.md`/`companies.json`**

If Steps 2–5 surfaced anything not already documented (an ATS detection
edge case, a field-mapping surprise), add it to the relevant adapter's
`api-reference.md` Quirks section now, while it's fresh — this is exactly
the kind of thing `/add-portal`'s own `url-reference.md` convention exists
to capture for future maintainers.

No commit for this task unless Step 6 found something to record, in which
case:

```bash
git add .agents/ats/<adapter>-ats/api-reference.md
git commit -m "docs: record <adapter> quirk found during e2e verification"
```
