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
