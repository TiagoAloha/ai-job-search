# Workday CXS (Career Experience Site) API — reference

Public, unauthenticated, **POST-based** JSON API, one namespace per
company tenant. The most fragile of the four adapters — verify against a
real tenant before trusting this in production (see the cli README).

## Identifying a tenant and site

A company's Workday careers URL looks like:

    https://acme.wd5.myworkdayjobs.com/en-US/External

- **`{tenant}`** (the `--tenant` flag) is the full host prefix, `acme.wd5` —
  keep the `.wd5` shard suffix, it varies per company and is not guessable
  from the company name alone.
- **`{site}`** (the `--site` flag) is the path segment after the locale,
  `External` above (other companies use `Careers`, `Workday_Careers`, etc.
  — read it off the company's own careers URL).
- The CXS API path uses the tenant **without** its `.wdN` suffix. The
  adapter derives this bare form from `--tenant` by stripping a trailing
  `.wd\d+`; if the pattern doesn't match, it uses `--tenant` verbatim
  (falls back gracefully rather than erroring, since a small number of
  legacy tenants omit the shard suffix from their hostname).

## Search (list a company's open postings)

    POST https://{tenant}.myworkdayjobs.com/wday/cxs/{bare_tenant}/{site}/jobs
    Content-Type: application/json

    {"appliedFacets": {}, "limit": 20, "offset": 0, "searchText": ""}

```json
{
  "total": 1,
  "jobPostings": [
    {
      "title": "Software Engineer",
      "externalPath": "/job/Remote/Software-Engineer_R-12345",
      "locationsText": "Remote",
      "postedOn": "Posted 3 Days Ago",
      "bulletFields": ["R-12345"]
    }
  ]
}
```

## Detail (single posting)

    GET https://{tenant}.myworkdayjobs.com/wday/cxs/{bare_tenant}/{site}{externalPath}

Returns a richer object for the one posting, including a `jobDescription`
HTML field.

## Quirks

- **No absolute posting date.** `postedOn` is relative text ("Posted Today",
  "Posted 3 Days Ago") — the adapter maps `date` to `null` rather than
  guess-parsing a relative string into a real date, per the portal-skill
  contract's "missing values are null, never omitted" rule.
- **No numeric/opaque id field.** `bulletFields[0]` is normally the
  requisition ID (e.g. `"R-12345"`) and is used as `id`; if a posting has an
  empty `bulletFields`, `externalPath` itself is used as `id` instead (it is
  always unique per posting) so `id` is never null.
- **Pagination** uses `offset`/`limit` in the POST body, not a page number —
  `search`'s own `--limit` flag is applied client-side on top, same as
  every other adapter, but the CLI always requests `limit: 20` from Workday
  itself per call (raising this is unnecessary for how `/scrape-companies`
  uses the adapter, and keeps each call small).
- The exact `{site}` slug and whether the tenant subdomain needs `.wdN` at
  all **varies per company** and is exactly the kind of thing that only
  becomes certain by testing against a real tenant — see the cli README's
  live-verification step.
