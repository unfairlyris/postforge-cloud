# External clients (API v1)

Use the owner's Integrasi & API page to issue the minimum scoped key. Do not share a worker token, owner session, OAuth credential, or key in a URL. See [OpenAPI 3.1](openapi-v1.json). Writes require ENABLE_EXTERNAL_WRITES=1 and migration 0013; read quotas require 0014. No automatic publish endpoint.

## Python CLI (3.11+, standard library)

Set POSTFORGE_API_URL to your actual HTTPS workspace origin and POSTFORGE_API_TOKEN securely in your process environment, or omit the token to use a hidden prompt. Do not put a token in command-line arguments, shell history, or a committed file.

```sh
python connectors/postforge-api.py status
python connectors/postforge-api.py posts --page 0
python connectors/postforge-api.py schedule-context --post-id YOUR_DRAFT_ID
python connectors/postforge-api.py create-draft --body draft.json --idempotency-key draft_001
python connectors/postforge-api.py request-schedule --body proposal.json --idempotency-key schedule_001
````

Draft example (creates only private cloud scratch):

```json
{"title":"Review this clip","caption":"Draft caption","platform":"youtube","madeForKids":false}
```

For proposal.json, copy the proposal object returned by schedule-context and add due as a future Unix timestamp in seconds (max 90 days). Submit it unchanged otherwise. The owner must explicitly review exact channel, caption, audience, privacy, rights and time in Integrasi & API. Only approval schedules the existing YouTube draft. No other platform scheduling through this API yet.

On a lost response, retry a write manually only with exactly the same body and idempotency key, using the same client identity. The CLI never retries or follows redirects. HTTP 409 means conflict or stale target; 429 is quota/receipt cap; 503 means disabled or migration missing. Read 500/key, 2000/workspace UTC day after 0014. Write 20/key and 100/workspace rolling 24h, 2000 receipts total. Existing keys without read scopes retain their legacy fields; new ones omit provider errors/IDs. Page 0–10000, 50 records. Receipt means accepted, not published.

## n8n (manual HTTP Request node configuration)

Use an HTTP Request node with the actual HTTPS workspace URL. Configure a Header Auth credential named Authorization with value Bearer followed by the scoped token; use n8n's credential store, not workflow JSON or expression logs. Disable redirects and automatic retries. GET /api/v1/status, /media, /posts or /schedule-requests?postId=... with the matching scope. For POST /api/v1/drafts or /api/v1/schedule-requests set JSON body, Content-Type application/json and a stable Idempotency-Key generated once per logical request (persist it outside transient retries). Read errors from status/code, route 409/429/503 to manual review. Do not connect an automatic publish workflow. No n8n instance or paid service is provisioned by this repository.
