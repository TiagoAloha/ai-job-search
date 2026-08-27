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
