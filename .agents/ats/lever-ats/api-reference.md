# Lever Postings API — reference

Public, unauthenticated JSON API.

## Search (list a company's open postings)

    GET https://api.lever.co/v0/postings/{site}?mode=json

`{site}` is the slug in the company's `jobs.lever.co/<site>` URL. Response
is a **bare JSON array**, not wrapped in an object:

```json
[
  {
    "id": "abcd1234-uuid",
    "text": "Software Engineer",
    "categories": { "location": "Copenhagen", "team": "Engineering", "commitment": "Full-time" },
    "descriptionPlain": "...",
    "hostedUrl": "https://jobs.lever.co/acme/abcd1234-uuid",
    "createdAt": 1690000000000
  }
]
```

`createdAt` is epoch milliseconds.

## Detail (single posting)

    GET https://api.lever.co/v0/postings/{site}/{id}?mode=json

Returns one posting object in the same shape as an array item above (not
wrapped, not an array).

## Quirks

- No field carries the company's display name — same `--company-name` flag
  pattern as `greenhouse-ats`.
- `categories.location` is absent (not merely empty) on some postings —
  treat as `null`, not an empty string.
- An unknown `{site}` returns an empty array `[]` with HTTP 200, not a 404.
