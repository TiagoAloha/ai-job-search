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
