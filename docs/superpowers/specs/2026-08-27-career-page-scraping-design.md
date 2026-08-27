# Design: Company Career-Page Scraping

**Status:** approved, not yet implemented
**Date:** 2026-08-27
**Sub-project 1 of 3** in a larger extension effort (career-page scraping → outreach drafting → supervised auto-apply). This spec covers career-page scraping only.

## Problem

`/scrape` finds jobs via portal-search APIs (four Danish portals, LinkedIn's guest job-search endpoint, freehire.me). It has no way to track vacancies at a specific list of companies the user cares about, independent of whether those companies' postings happen to surface through a portal search. This add-on closes that gap without modifying `/scrape` itself, producing results in the same shape `/rank` already consumes.

## Why this isn't "just another portal skill"

Portal skills (`jobindex-search`, etc.) are bespoke per *portal* because one portal's HTML/API shape serves thousands of postings across many companies. Company career pages invert that: many *different* companies, but a large fraction of them run on a handful of common ATS (Applicant Tracking System) platforms — Greenhouse, Lever, Ashby, Workday — that each expose one stable, well-known JSON API regardless of which company uses it. The efficient design is therefore a small number of ATS *adapters*, each reused across every company on that platform, plus a narrow fallback for companies running a genuinely bespoke in-house career page.

## Architecture

Two new commands, entirely inside the user's fork, following the repo's existing extension-point pattern (portal skills / `/add-template` / evaluation criteria) — no upstream-shared files are modified:

- **`/scrape-companies`** — the query command. Reads the company list, dispatches each entry to its resolved ATS adapter or bespoke recipe, fetches current openings, and writes results into the *same* `job_scraper/seen_jobs.json` that `/scrape` uses (tagged by source), so `/rank` and `/apply` require zero changes to consume company-sourced postings alongside portal-sourced ones.
- **`/add-company`** — the onboarding command (parallel to `/add-portal`). Given a company name and careers URL, detects whether it runs on a known ATS and records the board token, or — if not — investigates the page and writes a bespoke WebFetch recipe.

### File layout

```
.agents/ats/                       # ATS adapter CLIs (NOT under .agents/skills/ — see below)
├── greenhouse-ats/
├── lever-ats/
├── ashby-ats/
└── workday-ats/
.claude/skills/company-scraper/    # /scrape-companies orchestration logic (SKILL.md + steps)
.claude/commands/
└── add-company.md                 # /add-company generator (parallel to /add-portal)
company_scraper/
├── companies.json                 # resolved company list (gitignored, personal data)
└── recipes/                       # bespoke WebFetch recipes for non-ATS companies
```

`/scrape-companies` has **no command file** — same as `/scrape` today, which is implemented purely as the `job-scraper` skill's `SKILL.md` description triggering on the phrase, with no file under `.claude/commands/`. `company-scraper`'s `SKILL.md` description triggers on "/scrape-companies" the same way. `/add-company`, like `/add-portal`, *is* a one-shot generator command, so it does get a `.claude/commands/add-company.md` file.

### Why adapters live outside `.agents/skills/`

`/scrape` Step 1b auto-discovers *every* `SKILL.md` under `.agents/skills/*/` and drives it as a portal CLI with a `--query` flag pulled from `search-queries.md`. An ATS adapter takes `--company <token>` instead (it returns one company's full posting list, not a keyword search) — if placed under `.agents/skills/`, `/scrape` would auto-discover and misdrive it. Rather than teach `/scrape` a `kind:` distinction (which would mean editing the shared `job-scraper` skill), the adapters live in a sibling directory, `.agents/ats/`, that `/scrape` never globs. `/scrape-companies` looks there instead.

## Components

### ATS adapter contract (`.agents/ats/<name>/`)

Mirrors the portal-skill contract wherever it still applies, diverges where the domain differs:

- **Commands:** `search --company <token> [--format json|table|plain] [--limit N]` and `detail <id> --company <token>`. No `--query` — an ATS API returns a company's current posting list wholesale.
- **Workday only:** two additional required flags, `--tenant` and `--site` — Workday's API is namespaced per tenant/site rather than one global board token, and is the adapter most likely to need iteration during live testing (heavier, POST-based, more pagination complexity than the other three).
- **Output shape:** identical to portal CLIs — `{ "meta": {...}, "results": [{ id, title, company, location, date, url }] }`. `deadline` is typically unavailable from ATS APIs and stays `null`.
- **Errors/backoff:** same conventions as portal skills — stderr JSON `{error, code}`, exit 1, backoff with jitter on 429/5xx, zero runtime dependencies by default.
- **Tests:** run against **recorded fixture responses**, not live requests — consistent with the repo's CI policy that no live portal (or now, ATS) requests happen in CI. Each ATS's JSON response shape is a versioned, stable public API, making a captured fixture reliable, unlike parsing anchors on HTML markup that drift.

### `company_scraper/companies.json`

```json
{
  "companies": [
    {
      "name": "Acme Corp",
      "careers_url": "https://acme.com/careers",
      "ats": "greenhouse",
      "token": "acme",
      "resolved_date": "2026-08-27",
      "status": "active"
    }
  ]
}
```

- `ats` ∈ `"greenhouse" | "lever" | "ashby" | "workday" | "bespoke"`.
- `bespoke` entries carry `recipe` (path under `company_scraper/recipes/`) instead of `token`.
- Workday entries carry `workday_tenant` and `workday_site` instead of a single `token`.
- `status` ∈ `"active" | "broken" | "no_ats_detected"`. `broken` is set by the health check below when a previously-working entry stops returning usable results; `no_ats_detected` is set by `/add-company` when no known ATS matched and the user declined the bespoke-recipe path.
- Resolution happens **once**, at `/add-company` time (or on-demand re-resolve for a `broken`/`no_ats_detected` entry), not on every `/scrape-companies` run — avoiding a detection fetch per company per run.

### Integration with `job_scraper/seen_jobs.json`

Reuses `/scrape`'s exact schema. Company-sourced entries are tagged `"source": "company"` and `"portal": "company:<name>"` (parallel to how `/scrape` tags portal-sourced entries with the portal's skill name), so `/rank`'s dedup logic, `/scrape`'s presentation table, and `/apply`'s tracker-writing all continue to work unmodified — a company-sourced row is just another row with a different tag.

### `/add-company` flow (parallel to `/add-portal`)

1. Ask for company name + careers URL.
2. Try each ATS adapter's detection signature against the URL/page (redirect target, embedded API calls referencing a known ATS domain, canonical links) to identify `ats` + `token` (or `workday_tenant`/`workday_site`).
3. On a match: record the entry, then **mandatory live test-run** of `search --company <token>` before registering (same discipline as `/add-portal` Step 4 — never register unverified).
4. On no match: investigate the page the way `/add-portal` Step 2 does (fetch, identify field anchors, check `robots.txt`/ToS same as the portal generator), write a bespoke recipe to `company_scraper/recipes/<company>.md`, then live-test that recipe's WebFetch path before registering. If the page requires login or `robots.txt` disallows it, decline exactly as `/add-portal` does for auth-walled portals.
5. Set `status: "active"` and `resolved_date` on success; `status: "no_ats_detected"` if the user declines the bespoke path.

### Health checking

`/scrape-companies` gets a per-company analog of `/scrape` Step 4.75: a company whose adapter call returns nothing/garbled fields where it previously returned results is flagged suspect and reported (never silently dropped), with an offer to flip its `status` to `broken` — pending user confirmation, same as `/scrape`'s `enabled` toggle offer. Because health is tracked per-company rather than per-adapter, one company breaking doesn't implicate the whole ATS adapter unless every company on that adapter goes dark in the same run, which is reported as adapter-level suspicion.

## Execution flow (`/scrape-companies`)

Mirrors `/scrape`'s shape for behavioral consistency between the two commands:

0. **Load state:** `job_scraper/seen_jobs.json`, `job_search_tracker.csv`, `company_scraper/companies.json`.
1. **Search:** for each `active` company entry, dispatch in parallel — known-ATS entries call their adapter's `search --company <token>`; `bespoke` entries run the WebFetch recipe. `broken`/`no_ats_detected` entries are skipped and reported, never retried silently.
2. **Fetch & parse:** run `detail` (adapter or recipe) only for promising results, same "don't detail everything" discipline as `/scrape` Step 2.
3. **Dedup & fit:** same rule as `/scrape` — skip if already in `seen_jobs.json` or the tracker; same quick fit assessment and Language Gate; same mass-posting detection (Step 2.5 logic is pool-based pattern matching, not portal-specific, so it applies unchanged).
4. **Store:** write to `seen_jobs.json` with `source`/`portal` tagging above.
5. **Referral links:** same LinkedIn recruiter/peer search-link generation as `/scrape` Step 4.5, applied identically to company-sourced high/medium-fit results.
6. **Present:** same table format as `/scrape`, plus a `health:` line per suspect company/adapter.

`/rank` and `/apply` need **no changes** — both already read `seen_jobs.json`/the tracker generically by schema, not by source.

## Testing

- Each ATS adapter: `bun test` against a recorded fixture response (network-free, matching CI's no-live-requests policy) plus arg-validation tests (e.g. missing `--company` exits 1 with the standard stderr JSON error).
- `/add-company`'s live test-run step is the one place real network calls happen — manual, not CI, same as `/add-portal`.
- CI picks up the new adapters automatically the same way it already discovers portal CLIs, provided their `package.json` scripts (`test`, `typecheck`) follow the existing convention — this needs the CI workflow's discovery glob checked/extended during implementation if it's scoped specifically to `.agents/skills/*/cli`.

## Open items for the implementation plan

- Exact ATS detection signatures (redirect patterns, canonical domains, embedded script/API markers) for each of the four platforms — to be nailed down during `/add-company`'s own build via real investigation, not guessed here.
- Whether `.github/workflows/ci.yml`'s CLI-discovery glob needs updating to also cover `.agents/ats/*/cli` (currently scoped to `.agents/skills/*/cli` per the README's file-structure listing) — flagged in Testing above, confirm during implementation.
