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
