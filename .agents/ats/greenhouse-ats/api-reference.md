# Greenhouse Job Board API — reference

Public, unauthenticated JSON API. No rate-limit documentation published;
this adapter backs off on 429/5xx like every other CLI in this repo.

## Search (list a company's open postings)

    GET https://boards-api.greenhouse.io/v1/boards/{board_token}/jobs

`{board_token}` is the slug in the company's `boards.greenhouse.io/<token>`
URL. Search does not request `content=true` — `search` only reads
`id`/`title`/`location`/`date`/`url` from each job, never the HTML
description, and `detail` always makes its own separate request (via
`jobUrl()`'s own `?questions=true`) regardless, so fetching content here
would only waste bandwidth on boards with many postings.

Response:

```json
{
  "jobs": [
    {
      "id": 123456,
      "title": "Software Engineer",
      "updated_at": "2026-08-01T12:00:00-04:00",
      "location": { "name": "Remote" },
      "absolute_url": "https://boards.greenhouse.io/acme/jobs/123456"
    }
  ],
  "meta": { "total": 1 }
}
```

## Detail (single posting)

    GET https://boards-api.greenhouse.io/v1/boards/{board_token}/jobs/{job_id}?questions=true

Returns one job object in the same shape as an item in `jobs[]` above.

## Quirks

- No field carries the company's display name — the adapter takes it via
  `--company-name` instead of trying to derive it from the response.
- `updated_at` is the last-modified date, not the original posting date;
  Greenhouse's public API does not expose a separate "posted" date. Used as
  `date` anyway since it is the closest available signal, truncated to
  `YYYY-MM-DD`.
- A `board_token` with zero postings returns `{"jobs": [], "meta": {"total": 0}}`,
  not a 404 — treat an empty array as a valid, successful result.
- Real API responses return `content` with HTML-entity-escaped tags (`&lt;p&gt;` rather than `<p>`), confirmed live against a real board — `detail.ts` decodes entities before stripping tags to handle this.
