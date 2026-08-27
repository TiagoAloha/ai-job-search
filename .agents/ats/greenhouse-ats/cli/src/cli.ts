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
