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
   description comes back. (Workday: `search`'s `id` is normally a bare
   requisition code like `"R-12345"` (from `bulletFields[0]`), and
   `workday-ats detail` rejects any id that doesn't start with `/` - if
   that's what you have, re-derive the externalPath from that same
   result's `url` field instead, e.g. strip the
   `https://<tenant>.myworkdayjobs.com/en-US/<site>` prefix from `url` to
   recover it, then pass that to `detail`. The other three ATSes' `id`
   fields work directly with `detail` as-is.)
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
