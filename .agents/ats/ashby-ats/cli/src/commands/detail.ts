import { boardUrl, decodeHtmlEntities, fetchJSON, toPosting, writeError, type AshbyBoard } from "../helpers.js"

export interface DetailOpts {
  id: string
  company: string
  companyName: string
  format: "json" | "plain"
}

export async function runDetail(opts: DetailOpts): Promise<number> {
  try {
    // No dedicated single-posting endpoint — fetch the board list and filter
    // to the matching id (see api-reference.md "Detail" section).
    const board = await fetchJSON<AshbyBoard>(boardUrl(opts.company))
    const job = board?.jobs.find((j) => j.id === opts.id)
    if (!job) {
      writeError(`no posting found for id "${opts.id}" on board "${opts.company}"`, "NOT_FOUND")
      return 1
    }
    const posting = toPosting(job, opts.companyName)
    const description = job.descriptionHtml
      ? decodeHtmlEntities(job.descriptionHtml).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()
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
