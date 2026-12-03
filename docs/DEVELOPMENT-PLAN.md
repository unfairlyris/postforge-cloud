# PostForge Cloud — delivery plan

Baseline: 0.3.0 / 24851d3. Product direction: single-owner short-form content studio, OpenShorts compute on Windows, low-cost Cloudflare orchestration. Preserve navy/cream/mint branding and existing workflows. Do not enable billable services, publish real posts, or relax authentication to demo a feature.

## Release gates for every batch
- Write scope, dependency and acceptance criteria before changes; document changed files and migrations. No unrelated redesign.
- Every interactive control has an implemented action, validation, loading, success/error and empty states. Unsupported provider features visibly state the limitation.
- Maintain owner/session/CSRF protections; never commit or return secrets. Test authorized and unauthorized actions.
- Run syntax and integration tests; add actual browser tests for critical flows. Test narrow screens, keyboard/focus, light and dark mode. Distinguish mocks, local DB, provider sandbox, production checks.
- Additive migrations where possible; document backup and rollback. Do not claim GitHub push means Cloudflare deployment. Verify active deployment and smoke tests separately.
- Record actual completed items, failures, blockers and carry-over here. Prioritize vertical workflows over new sidebar items.

## Batch 01 — Stabilization (0.3.1)
Scope: atomic bounded bulk update; draft-rule scan fairness and multi-platform drafts; full DB counts; bounded JSON; restore small chunks. No changes to OAuth/hosting.
Acceptance: 25 posts use a single DB batch; stale/leased jobs and disconnected accounts are not updated; new draft audience required; existing audience preserved; rule never publishes, never recreates cancelled platform target; scan cursor progresses; counts are aggregate with honest fallback; restore splits records and reports partial progress.
Implementation in this release: above items; tests/operations.test.mjs updated. Mock operations checks and targeted SQLite SQL checks passed; full integration, real browser, D1/Cloudflare production still unverified. CI workflow proposed separately. Remaining scheduler throughput, durable queue and remote state move to Batch 03; pagination/data model to Batches 02–04.

## Batch 02 — Command Center & design system (0.4)
Visual: group sidebar into Workspace, Content, Intelligence, Automation, Management; collapsible navigation; responsive top bar with command palette, notification badge, status; preserve original brand.
Function: real aggregate KPIs (media vs posts separately), upcoming 24h/7d, pipeline, actionable errors, job timeline and notification center with persisted read state. Reusable components, page-level error/loading/empty states, pagination. Avoid rendering entire workspace on background refresh.
Acceptance: dashboard counts agree with DB; each card links to filtered data; notifications are derived from real events and dismiss/reopen persists; keyboard/mobile navigation; no lost input after refresh; real browser navigation and error tests.

Implementation 0.4.0: grouped/collapsible sidebar, separate content search and keyboard command palette, database-backed Command Center, notification read/unread persistence, paginated active-job monitor and progress from uploaded bytes. Automatic refresh no longer replaces workspace DOM; it updates the unread badge only, and the dashboard snapshot is explicitly refreshed manually. Notification history is a bounded derived feed (latest 40 audit events, 20 failing jobs, current alerts, 80 maximum; 400 read IDs). Concurrent tab read updates are last-write-wins. Daily target remains indicative, not an enforced limit. Core module pagination, full job execution history, remote verification and browser/production gates remain carry-over. Added SQLite integration and Chromium test definitions; inspect Actions for actual status.

## Batch 03 — Publishing core & account manager (0.5)
Visual: account cards with verified identities, capability/connection badges; queue table with progress, attempts, per-job details, recovery actions and filters.
Function: separate accounts/vault records, bind posts to explicit immutable account IDs, legacy single-account migration without token exposure, disconnect safety; durable work state, lease fencing, quota-aware bounded dispatch, retry categories, dead-letter/reconciliation, pre-upload/publication timing, remote privacy and manual confirmation distinguished. Implement official TikTok Inbox and Meta Reels adapters only with supported credentials/permissions. Direct Post subject to TikTok policy; no bypass.
Acceptance: never publish to wrong account on reconnect; simulated restart/retry no duplicate posts; private vs public/confirmed status accurate; show failure and retry path; test authorized sandbox when available. Queue/R2 binding and billing are owner decisions; don't provision automatically.

Implementation slice 03A (0.4.1): workspace channel identity pin, verified account details, same-channel reconnect only, disconnect blocked with active jobs, actual remote channel/privacy checks, expired session stops for owner reconciliation, lease-guarded writes and server-confirmed transfer offsets. CI browser runner pinned to Ubuntu 24.04 after Ubuntu 26.04 incompatibility. Single-channel safety is intentional until per-post account vault migration; no multi-account, pre-upload, durable queue or Meta/TikTok adapters in this slice. Production verification pending.

Implementation slice 03B (0.4.2): additional YouTube channels with independent encrypted OAuth keys; immutable per-post account mapping written atomically with new drafts; legacy target preserved; account-specific reconnect, verify and disconnect; composer selector, account cards and detail target display. No schema migration required. Existing once-per-media/platform limit remains; automation and analytics still use legacy/default account; account metadata is retained when disconnected. Multi-account is YouTube only. Test fixtures cover isolation, immutable targets and account-specific scheduler behavior; see CI for actual execution status. 03C–03F remain pending.

Implementation slice 03C (0.4.3): D1-backed bounded dispatcher, account-local pause, explicitly enabled public pre-upload via YouTube publishAt, remote schedule verification, categorized retries and retry-after, review/dead-letter, per-post bounded audit timeline, overdue indicators. No new binding or billing; default one job per tick, optional two sequential jobs via PUBLISH_JOBS_PER_TICK=2 (not parallel or benchmarked). Local pause cannot cancel a provider schedule; edits and reschedules blocked while preupload enabled. No Cloudflare Queue provisioned. 03D–03F and full load/production verification pending.

Implementation slice 03D (0.4.4): Facebook Login for Business, explicit selection of returned Pages and linked professional Instagram accounts, encrypted Page token vault, opt-in per public manual job, immutable targets, direct R2 binary upload, staged processing/publish verification and conservative review on ambiguity. No new binding, no public R2 URL. Provider permission and live test pending. No automatic activation of legacy manual jobs. No Meta automatic retry or remote cancellation/reconciliation UI yet. 03E/03F pending.

Implementation slice 03E (0.4.5): experimental TikTok Login Kit, account identity, encrypted short-lived token, explicit Inbox opt-in, immutable target, private R2 via time-limited capability URL and verified domain PULL_FROM_URL, provider status polling, distinction between Inbox and completed publication, conservative ambiguous-init handling and status-only recovery. No Direct Post, automatic refresh or final privacy verification. Provider approval and verified URL property are prerequisites. 03F remains pending; CI runs regression across all earlier batches.

Implementation slice 03F (0.4.6): local dispatcher request-attempt telemetry, per-account daily new-job caps (WIB), atomic claim/start audit, account counts and error groups, bounded execution timeline, TikTok token rotation under account lock and status-only verification. System Health shows monitor and settings; Job Monitor links to it. Provider quota remaining and actual publication timing are not measured. Default cap disabled; existing jobs are not throttled by cap. Request counters are best-effort and exclude interactive calls, external downloads and crashes before audit. No new paid resources or DB migration. All six publishing sub-batches implemented at code level; production release gates remain open (provider approval/credentials, real publication, load tests, remote cancellation/reconciliation for Meta/TikTok, full multi-account analytics, dedicated queue and backup/recovery). CI must be checked for actual results before Batch 04.

## Batch 04 — Professional content studio (0.6)
Visual: two-column composer with platform tabs, vertical preview, counters, validation summary; media grid/list, search/filter, collection navigation, details drawer; presets and ideas.
Function: cloud autosave + revision conflict, platform-specific settings supported by actual adapters, reusable presets, duplicate draft safely, direct upload/approval flow, library pagination, tags/collections, ffprobe metadata, thumbnail/sidecar, upload progress/resume, retention and recycle bin.
Acceptance: refresh preserves draft; cross-tab edits handled; platform capability controls validate; no unusable cover controls; upload interrupted and resumed in sandbox; media records/object consistency and recoverable deletion.

Implementation slice 04A (0.5.0): responsive two-column composer, metadata tabs for selected platforms with preserved inactive inputs, live vertical preview with actual approved video and effective metadata, character counts, account-specific connection status, local preflight checks (approved video, duplicate snapshot, rights, metadata lengths, date and selected YouTube account), explicit provider limitations, sticky save bar, and Chromium regression for typing/tab preservation, local saved draft, disconnected account guard, responsive composer and submitted payload. Existing backend validation, explicit Meta/TikTok opt-in and local browser scheduling preserved. Preview is illustrative, not exact platform rendering. No cloud autosave/revision history, per-platform privacy/schedule, cover editor, media library redesign or upload changes yet. No new migration or billing.

Implementation slice 04B (0.5.1): database library with 24-row pages, search by name/source/tags, state/platform/unused filters, deterministic sorting, grid/list preference, virtual single-collection membership with create/rename/delete and 1–25 item assignment, existing bulk review, private video preview, detail inspector with metadata/transcript and distribution status. No R2 duplication, schema migration or paid service. Thumbnails are native video preview frames (not generated image assets); no transcoding, multi-collection tags, nested folders, cloud draft autosave or resumable upload yet. Pagination does not replace the existing global state snapshot used by other pages. See regression CI for actual results.

Implementation slice 04C (0.5.2): separate cloud draft workspaces for new posts, explicit opt-in debounced autosave, local recovery, save indicator, cross-device draft list and open, copy/fork, last five changed revisions with restore, compare-and-swap concurrency protection and confirmed deletion. Stored rights consent intentionally omitted. Existing queued-post editing remains unchanged; workspace save never creates publishing jobs. Workspaces remain reusable after submission, explicit deletion required. 100 workspace cap, no new schema/billing. No live multi-device production test or full backup integration yet.

## Batch 05 — Smart content planner (0.7)
Visual: weekly/monthly/day and queue views, platform filters, empty slot markers, conflict warnings, drag + keyboard/manual fallback.
Function: explicit IANA timezone (WIB default), recurring slots per account, daily cap/min spacing, deterministic next slot, CSV preview/validation/import, missed schedule and bulk reschedule. Distinguish target time from actual provider publication.
Acceptance: UTC conversion tested; same input in different browser timezone yields same target; conflicts and limits enforced server side atomically; no schedule on disabled account; CSV invalid rows reported.

## Batch 06 — OpenShorts and workflow engine (0.8)
Visual: worker dashboard with transfer/job states, progress from real bytes, execution history, rule condition editor with preview.
Function: Windows-friendly agent, explicit watched folder, recursive opt-in, ffprobe and sidecar sync, receipt verification, persistent retries/backoff, worker-scoped tokens, heartbeats while uploading, configurable limits. Workflow trigger/condition/action records, dry run, deterministic priority, execution history and manual approval; never silently auto-publish.
Acceptance: restart/retry resumes safely; duplicate avoided; missing or oversized media visibly reported; local source never deleted; unsupported metadata explicit; offline detection based on reported heartbeat; test on actual Windows host before marking live.

## Batch 07 — AI and performance intelligence (0.9)
Visual: AI workspace with source selection, provider/model, editable variants, history and usage; analytics period/platform filters, charts, top clips, monetization actual vs estimates.
Function: provider adapters with opt-in, per-request/budget limits and explicit data disclosure, transcript templates, batch review; YouTube Shorts reports and eligible metrics; snapshots, growth, official Meta/TikTok metrics where permitted; distinguish missing values from zero.
Acceptance: no paid request by default; providers can fail safely; no secret in UI; verify metric definitions/scope, no fake values or extrapolated revenue labeled actual; charts match retrieved data.

## Batch 08 — Agent-ready integrations (0.10)
Visual: integration settings, token scope chooser, webhook delivery history, endpoint examples.
Function: versioned scoped REST API (read and draft write; explicit publishing permission), idempotency/rate limits, OpenAPI, signed webhooks and retries; n8n examples, CLI and MCP server with least privilege and approval for publishing.
Acceptance: unauthorized scope denied; token rotation/revocation; replay/idempotency and webhook signature tests; no arbitrary outbound SSRF; MCP tools advertise true capabilities, no direct vault access.

## Batch 09 — Production hardening (1.0 candidate)
Visual: health/release status, storage/archive/recovery controls, diagnostics.
Function: consistent DB + media backup manifest, restore to staging, no replay of active jobs without explicit reconciliation; key/session rotation and revocation, security review, CI, browser E2E, deployment smoke, alerts and rollback runbook.
Acceptance: recovery drill with staging data; no creds in backups; successful CI, real browser flows, actual runtime checks with owner-approved accounts; production is not declared ready until gates pass.

## Constraints
External API review, platform account eligibility, Cloudflare resources and user credentials cannot be manufactured by code. Use manual queues and clear disabled/unconfigured states rather than fake working integrations. No automatically enabled paid services. Treat plan as a living backlog; do not claim later batches implemented merely because documented.
