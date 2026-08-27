import { decodeHtmlEntities, fetchJSON, jobDetailUrl, toPosting, writeError, type WorkdayJobPosting } from "../helpers.js"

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
      ? decodeHtmlEntities(job.jobDescription).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()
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
