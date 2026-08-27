import { decodeHtmlEntities, fetchJSON, jobUrl, toPosting, writeError, type GreenhouseJob } from "../helpers.js"

export interface DetailOpts {
  id: string
  company: string
  companyName: string
  format: "json" | "plain"
}

export async function runDetail(opts: DetailOpts): Promise<number> {
  try {
    const job = await fetchJSON<GreenhouseJob>(jobUrl(opts.company, opts.id))
    if (!job) {
      writeError(`no posting found for id "${opts.id}" on board "${opts.company}"`, "NOT_FOUND")
      return 1
    }
    const posting = toPosting(job, opts.companyName)
    const description = job.content
      ? decodeHtmlEntities(job.content).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()
      : null

    if (opts.format === "plain") {
      process.stdout.write(
        `${posting.title}\n${posting.company} · ${posting.location || "—"}\n\n${description || "(no description)"}\n`,
      )
    } else {
      process.stdout.write(JSON.stringify({ ...posting, description }, null, 2) + "\n")
    }
    return 0
  } catch (e) {
    writeError(e instanceof Error ? e.message : String(e), "DETAIL_FAILED")
    return 1
  }
}
