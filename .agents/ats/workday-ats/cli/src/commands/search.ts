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
