// Data source: Ashby's public Job Board API. No authentication required.
// See ../api-reference.md for the endpoint shapes and the single-endpoint
// "detail" quirk.

export function boardUrl(boardName: string): string {
  return `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(boardName)}?includeCompensation=false`
}

export function writeError(error: string, code: string): void {
  process.stderr.write(JSON.stringify({ error, code }) + "\n")
}

const UA = "Mozilla/5.0 (compatible; ashby-ats-cli/1.0)"

/** Fetch JSON with exponential backoff on 429/5xx. Returns null on a 404. */
export async function fetchJSON<T>(url: string): Promise<T | null> {
  const maxRetries = 6
  let delay = 500
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const response = await fetch(url, {
      headers: { "User-Agent": UA, Accept: "application/json" },
      signal: AbortSignal.timeout(15000),
    })
    if (response.status === 429 || response.status >= 500) {
      if (attempt === maxRetries) throw new Error(`Request failed: ${response.status} ${response.statusText}`)
      const jitter = Math.floor(Math.random() * 500)
      await new Promise((r) => setTimeout(r, delay + jitter))
      delay = Math.min(delay * 2, 8000)
      continue
    }
    if (response.status === 404) return null
    if (!response.ok) throw new Error(`Request failed: ${response.status} ${response.statusText}`)
    return (await response.json()) as T
  }
  throw new Error("Request failed after max retries")
}

export interface AshbyJob {
  id: string
  title: string
  location: string | null
  publishedAt: string
  jobUrl: string
  descriptionHtml?: string
}

export interface AshbyBoard {
  jobs: AshbyJob[]
}

export interface Posting {
  id: string
  title: string
  company: string
  location: string | null
  date: string | null
  url: string
}

export function toPosting(job: AshbyJob, companyName: string): Posting {
  return {
    id: job.id,
    title: job.title,
    company: companyName,
    location: job.location ?? null,
    date: job.publishedAt ? job.publishedAt.slice(0, 10) : null,
    url: job.jobUrl,
  }
}
