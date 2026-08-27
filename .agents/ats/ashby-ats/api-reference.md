# Ashby Job Board API — reference

Public, unauthenticated JSON API.

## Search (list a company's open postings)

    GET https://api.ashbyhq.com/posting-api/job-board/{board_name}?includeCompensation=false

`{board_name}` is the slug in the company's `jobs.ashbyhq.com/<board_name>`
URL.

```json
{
  "jobs": [
    {
      "id": "a1b2c3d4",
      "title": "Software Engineer",
      "location": "Remote",
      "department": "Engineering",
      "publishedAt": "2026-01-01T00:00:00.000Z",
      "jobUrl": "https://jobs.ashbyhq.com/acme/a1b2c3d4",
      "descriptionHtml": "<p>...</p>"
    }
  ]
}
```

## Detail (single posting)

Ashby's public API has **no separate single-posting endpoint** — the list
response above already includes `descriptionHtml` per job. `detail` fetches
the same board-list endpoint and filters client-side to the matching `id`.
This costs the same one request as a dedicated endpoint would, at the price
of discarding the rest of the list.

## Quirks

- No field carries the company's display name — same `--company-name` flag
  pattern as the other adapters.
- `location` is a free-text string (not an object like Greenhouse's), and is
  absent on some postings — treat as `null`.
- An unknown `{board_name}` returns HTTP 404 (unlike Greenhouse/Lever, which
  return an empty success body) — mapped to a `NOT_FOUND`-flavored empty
  result the same way a 404 is handled elsewhere: `fetchJSON` returns `null`,
  and `search`/`detail` treat that as "zero postings," not a crash.
