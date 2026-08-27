// Data source: Greenhouse's public Job Board API. No authentication required.
// See ../api-reference.md for the endpoint shapes.

function numericEntity(cp: number): string {
  return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ""
}

/** Decode HTML entities. Some ATS APIs (confirmed live: Greenhouse) return
 * description content with literal HTML-escaped tags (&lt;p&gt; rather than
 * <p>) — decoding before tag-stripping handles that; it is also a safe
 * no-op on already-raw HTML with no entities to decode. */
export function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, dec) => numericEntity(parseInt(dec, 10)))
    .replace(/&#[xX]([0-9a-fA-F]+);/g, (_, hex) => numericEntity(parseInt(hex, 16)))
    .replace(/&nbsp;/g, " ")
}

export function boardUrl(token: string): string {
  return `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(token)}/jobs?content=true`
}

export function jobUrl(token: string, id: string): string {
  return `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(token)}/jobs/${encodeURIComponent(id)}?questions=true`
}

export function writeError(error: string, code: string): void {
  process.stderr.write(JSON.stringify({ error, code }) + "\n")
}

const UA = "Mozilla/5.0 (compatible; greenhouse-ats-cli/1.0)"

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
      if (attempt === maxRetries) {
        throw new Error(`Request failed: ${response.status} ${response.statusText}`)
      }
      const jitter = Math.floor(Math.random() * 500)
      await new Promise((r) => setTimeout(r, delay + jitter))
      delay = Math.min(delay * 2, 8000)
      continue
    }
    if (response.status === 404) return null
    if (!response.ok) {
      throw new Error(`Request failed: ${response.status} ${response.statusText}`)
    }
    return (await response.json()) as T
  }
  throw new Error("Request failed after max retries")
}

export interface GreenhouseJob {
  id: number
  title: string
  updated_at: string
  location: { name: string } | null
  absolute_url: string
  content?: string
}

export interface GreenhouseBoard {
  jobs: GreenhouseJob[]
  meta: { total: number }
}

export interface Posting {
  id: string
  title: string
  company: string
  location: string | null
  date: string | null
  url: string
}

export function toPosting(job: GreenhouseJob, companyName: string): Posting {
  return {
    id: String(job.id),
    title: job.title,
    company: companyName,
    location: job.location?.name ?? null,
    date: job.updated_at ? job.updated_at.slice(0, 10) : null,
    url: job.absolute_url,
  }
}
