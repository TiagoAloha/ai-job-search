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
