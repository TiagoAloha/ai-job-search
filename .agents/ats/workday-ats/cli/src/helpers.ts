// Data source: a Workday tenant's public CXS API. No authentication
// required. See ../api-reference.md for the endpoint shapes, the tenant/
// site identification rules, and the documented quirks (search has no
// absolute date, no plain numeric id; detail's response is nested under
// jobPostingInfo and does carry an absolute date).

function numericEntity(cp: number): string {
  return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ""
}

/** Decode HTML entities. Some ATS APIs (confirmed live: Greenhouse) return
 * description content with literal HTML-escaped tags (&lt;p&gt; rather than
 * <p>) — decoding before tag-stripping handles that; it is also a safe
 * no-op on already-raw HTML with no entities to decode. */
export function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, dec) => numericEntity(parseInt(dec, 10)))
    .replace(/&#[xX]([0-9a-fA-F]+);/g, (_, hex) => numericEntity(parseInt(hex, 16)))
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
}

/** Strip a trailing .wdN shard suffix, e.g. "acme.wd5" -> "acme". Falls
 * back to the input unchanged when the suffix isn't present. */
export function bareTenant(tenant: string): string {
  const m = tenant.match(/^([a-z0-9-]+)\.wd\d+$/i)
  return m ? m[1] : tenant
}

/** Validate --tenant before it's interpolated into a URL hostname. Allows
 * a bare tenant slug or one with a trailing .wdN shard suffix (e.g. "acme"
 * or "acme.wd5") — the same shape bareTenant() already expects. Rejecting
 * anything else here (rather than encodeURIComponent-ing it, which the
 * other three adapters do for their token/site/board values) prevents a
 * crafted --tenant from redirecting requests to an arbitrary host. */
export function assertValidTenant(tenant: string): void {
  if (!/^[a-z0-9-]+(\.wd\d+)?$/i.test(tenant)) {
    throw new Error(`invalid --tenant "${tenant}" - expected a host prefix like "acme" or "acme.wd5"`)
  }
}

export function jobsUrl(tenant: string, site: string): string {
  assertValidTenant(tenant)
  return `https://${tenant}.myworkdayjobs.com/wday/cxs/${bareTenant(tenant)}/${encodeURIComponent(site)}/jobs`
}

export function jobDetailUrl(tenant: string, site: string, externalPath: string): string {
  assertValidTenant(tenant)
  return `https://${tenant}.myworkdayjobs.com/wday/cxs/${bareTenant(tenant)}/${encodeURIComponent(site)}${externalPath}`
}

export function postingPageUrl(tenant: string, site: string, externalPath: string): string {
  assertValidTenant(tenant)
  return `https://${tenant}.myworkdayjobs.com/en-US/${site}${externalPath}`
}

export function writeError(error: string, code: string): void {
  process.stderr.write(JSON.stringify({ error, code }) + "\n")
}

const UA = "Mozilla/5.0 (compatible; workday-ats-cli/1.0)"

interface FetchInit {
  method?: "GET" | "POST"
  body?: unknown
}

/** Fetch JSON with exponential backoff on 429/5xx. Returns null on a 404. */
export async function fetchJSON<T>(url: string, init?: FetchInit): Promise<T | null> {
  const maxRetries = 6
  let delay = 500
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const response = await fetch(url, {
      method: init?.method ?? "GET",
      headers: { "User-Agent": UA, Accept: "application/json", ...(init?.body ? { "Content-Type": "application/json" } : {}) },
      body: init?.body ? JSON.stringify(init.body) : undefined,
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

export interface WorkdayJobPosting {
  title: string
  externalPath: string
  locationsText: string | null
  postedOn: string | null
  bulletFields: string[]
}

export interface WorkdayJobsResponse {
  total: number
  jobPostings: WorkdayJobPosting[]
}

export interface Posting {
  id: string
  title: string
  company: string
  location: string | null
  date: string | null
  url: string
}

export function toPosting(job: WorkdayJobPosting, tenant: string, site: string, companyName: string): Posting {
  return {
    id: job.bulletFields?.[0] || job.externalPath,
    title: job.title,
    company: companyName,
    location: job.locationsText ?? null,
    date: null, // Workday exposes only relative text ("Posted 3 Days Ago") - see api-reference.md
    url: postingPageUrl(tenant, site, job.externalPath),
  }
}

/** Shape of the detail endpoint's response - NOT the same shape as a
 * search-list WorkdayJobPosting. Every field the adapter reads lives
 * nested under jobPostingInfo (confirmed against a live tenant). */
export interface WorkdayJobPostingInfo {
  jobReqId: string
  title: string
  jobDescription: string | null
  location: string | null
  postedOn: string | null
  startDate: string | null
  externalUrl: string
}

export interface WorkdayJobDetailResponse {
  jobPostingInfo: WorkdayJobPostingInfo
}

/** Unlike search's toPosting, the detail path DOES have a genuine absolute
 * date (startDate) and a real absolute URL (externalUrl) - use them rather
 * than nulling/reconstructing. jobReqId (not externalPath) is the correct,
 * stable id here. */
export function toDetailPosting(detail: WorkdayJobDetailResponse, companyName: string): Posting {
  const info = detail.jobPostingInfo
  return {
    id: info.jobReqId,
    title: info.title,
    company: companyName,
    location: info.location ?? null,
    date: info.startDate ?? null,
    url: info.externalUrl,
  }
}
