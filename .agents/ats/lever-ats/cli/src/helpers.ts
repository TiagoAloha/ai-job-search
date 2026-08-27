// Data source: Lever's public Postings API. No authentication required.
// See ../api-reference.md for the endpoint shapes.

export function postingsUrl(site: string): string {
  return `https://api.lever.co/v0/postings/${encodeURIComponent(site)}?mode=json`
}

export function postingUrl(site: string, id: string): string {
  return `https://api.lever.co/v0/postings/${encodeURIComponent(site)}/${encodeURIComponent(id)}?mode=json`
}

export function writeError(error: string, code: string): void {
  process.stderr.write(JSON.stringify({ error, code }) + "\n")
}

const UA = "Mozilla/5.0 (compatible; lever-ats-cli/1.0)"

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

export interface LeverPosting {
  id: string
  text: string
  categories: { location?: string | null; team?: string | null; commitment?: string | null } | null
  hostedUrl: string
  createdAt: number
}

export interface Posting {
  id: string
  title: string
  company: string
  location: string | null
  date: string | null
  url: string
}

export function toPosting(job: LeverPosting, companyName: string): Posting {
  return {
    id: job.id,
    title: job.text,
    company: companyName,
    location: job.categories?.location ?? null,
    date: job.createdAt ? new Date(job.createdAt).toISOString().slice(0, 10) : null,
    url: job.hostedUrl,
  }
}
