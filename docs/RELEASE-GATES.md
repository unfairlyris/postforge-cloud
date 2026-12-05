# PostForge release gates — v0.7.64

This is an offline candidate, **not a production certification**. No new service, real provider request, billing change, R2 binding or production migration is authorized by these changes. Check exact main SHA and actual CI before each rollout. Do not follow legacy bootstrap instructions against an existing database.

## Offline gate

- All checks on exact SHA: Node 24 syntax/tests, Python 3.11 Linux/Windows, Chromium (mock API), Cloudflare Workers Build. A build success is not a verified login or deployed runtime acceptance. Fresh migration 0001–0015, 0008 upgrade with evidence, transaction rollback and integrity checks are tested with Node SQLite, not real D1.
- Read/write key scope, expiry/rotation/revoke; private draft/schedule approval and receipts; signed outbox, unknown no auto retry; disabled binding prevents arbitrary egress. MCP stdio 2025-11-25 local adapter only. n8n guide is manual configuration, not a live run or imported workflow test.
- 09A recovery v2 is a checksummed per-page export with documented consistency window; restore preview and atomic insert-only ideas/templates. No binary recovery, no full database restoration or credentials in manifest. Legacy restore is limited and confirmed.
- 09B identified compatibility leaks/cap races addressed; independent security review still required. Key digests and vault values excluded from exports. Owner-authored content can contain private text. External receipt payload retention and old client key rotation remain review items. Legacy workers remain separate shared-token clients until migrated to scoped agent keys. Do not print secrets, provider URLs, or raw sessions. Credential/permissions, rollback/rotation and SSRF must be rechecked before activation.

## Isolated staging (requires separate authorization)

1. Choose a separate Worker, database and test login/credentials. Verify the actual project/account and database ID twice; never copy the production OAuth/session vault or live publishing jobs to a running staging dispatcher. Keep scheduler paused, provider flags disabled, no R2 or webhook binding, no production keys. Keep public preview URLs disabled; set exact APP_ORIGIN.
2. Record pre-change SHA, deployed version, migration list, and independently verified database backup/recovery point. Review the forward migrations 0001–0015 against that list. On fresh disposable staging only, apply through the normal D1 migration runner in order; never manually edit already applied migration files. Upgrade test a separately restored sanitized fixture (0008 -> 0015). Check integrity, source record counts and preserved accounting/receipt evidence. Confirm no new jobs or outbound requests.
3. Deploy candidate exact SHA only after approval; verify authenticated runtime version and cache asset version, auth/CSRF, desktop/mobile navigation, UI preview/confirmation, disabled state where binding/permission absent, and old client regression. No real posting to prove functionality.
4. Restore drill: export nonsecret manifest, corrupt checksum, try duplicate/conflicting IDs, preview then restore only selected ideas/templates into disposable fixture. Check post/media/transfer/workflow/AI/analytics/receipt state unchanged. D1 backup restore drill is separate; compare row counts and evidence, scheduler remains paused. Never replay ambiguous external writes.
5. Performance/cost gate: capture Worker CPU/subrequests, D1 rows read/written, request durations p50/p95 and frontend load/interaction on representative staged data, in small bounded runs (100, 1000, 3000 media; 50/page; concurrent read/receipt tests within quotas). Record environment/date/SHA, actual limits and cost estimate from current Cloudflare dashboard. The offline SQL plan checks do not measure Worker CPU, billable reads, network or free-tier safety. No automatic load test against production. Full public/app.js modularization remains a future refactor; do not claim it completed.
6. Rollback: pause scheduler and all external mutation/provider flags first, record ambiguous provider/receipt state. Revert application to verified compatible prior SHA only after schema compatibility review. Schema migrations are forward-only; do not drop tables or restore an old database over live evidence. If necessary restore the pre-change recovery point into an isolated database, verify, reconcile external evidence, and switch only with owner approval. R2 binary recovery is deferred.

## Explicit open acceptance gates

| Gate | Status / evidence needed |
|---|---|
| 07C Instagram Insights | Not implemented: supported endpoint/credential ownership, actual granted scopes and consent path need verification. No fabricated metrics. YouTube/FB/TikTok mock adapters exist; actual provider data match and policy review pending. |
| 07F AI + analytics | Offline tests pass; owner-approved tiny sanitized provider test, actual budget/usage and invoice/metric verification not done. |
| 08D Webhook egress | Outbox/signing implemented. Trusted service binding and separately verified HTTPS/private-IP/DNS/rebinding/redirect policy required. No real external delivery. |
| 08E/F | Local MCP legacy revision and CLI contract tests only. Live host, modern MCP protocol, n8n live workflow and endpoint acceptance pending. |
| 09A | Metadata recovery works for safe subset; production D1 backup/restore, full restore and binary recovery not verified. |
| 09B | Independent security/privacy and live route review pending. |
| 09C | Offline keyset/due-index checks only; production-like CPU, D1 costs, UI performance, actual Windows host acceptance pending. |
| 09D | Local SQLite migration and CI gate; actual authorized D1 staging deployment, rollback/drill pending. |
| 09E/F | Real owner acceptance and release approval outstanding; do not label production-ready. |
| 06L / Storage | Deferred by owner; no new storage or billing. |

Use current official provider policies at acceptance time. Do not request new scope automatically or bypass review. Record actual outcomes separately, including unavailable features and failed checks.
