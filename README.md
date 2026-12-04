# PostForge Cloud / 0.7.47

Current checkpoint: 07C.2a analytics capability/schema foundation. YouTube analytics remains supported; Meta and TikTok publishing adapters are experimental, and their analytics are not implemented. Migration 0009 is code only, not an instruction to bootstrap or migrate production. R2 remains disabled/deferred.

**Studio extension:** see [STUDIO-API.md](docs/STUDIO-API.md) for current capabilities, read-only API keys, worker heartbeat, YouTube statistics and known limitations. Automatic cleanup defaults OFF unless enabled by the owner. v0.3.0 adds bulk operations, draft-generating rules, drag-and-drop planner, optional AI Studio and YouTube Analytics, metadata backup/limited restore, dark theme, and an optional folder watcher. Legacy setup instructions below remain relevant.

Private single-owner studio. Cloud migration of PostForge v8.1: keeps the original icon and workflow (media, review, scheduled posts, publishing), replaces local Python/SQLite/DPAPI with Workers/D1/AES-GCM. The public legal site remains at https://unfairlyris.github.io/postforge/. The private UI is an interim functional workspace, not the final visual direction.

**Release status:** foundation + YouTube cloud adapter candidate. Offline integration tests use SQLite, simulated R2, signed sessions and simulated Google responses; real Cloudflare and Google execution is NOT verified. TikTok, Instagram and Facebook are manual queues, not automatic adapters yet. Old tokens and databases are not migrated. OpenShorts connector is explicit file transfer; automatic render hooks are pending.

## 1 — Add source to the private repository
Extract this archive into `postforge-cloud` (package.json and wrangler.jsonc must be at repository root). Commit and push. No secrets, media, `.dev.vars` or `.env` in Git. Keep the existing public `postforge` repository unchanged. Node 22+ and npm required. A local terminal is only for deployment; no PC is required after cloud deployment.

```bash
npm install
npm run check
npm test
npx wrangler login
npx wrangler d1 create postforge-cloud
```
Copy the returned `database_id` into `wrangler.jsonc`, replacing `REPLACE_WITH_D1_ID`. Stay on Workers Free. Then:

```bash
npx wrangler d1 migrations apply postforge-cloud --remote
npm run deploy
```
The first deployment is deliberately locked (503/401/403), even static assets. Note the actual `https://postforge-cloud.<your-subdomain>.workers.dev` address. No public dashboard should be visible. Preview URLs disabled. Do not add an alternate public route.

## 2 — Google owner login (mandatory)

PostForge v0.1.1 uses Google OpenID Connect and a signed, secure HTTP-only session cookie. Only the configured owner's verified Google email is accepted. No public registration, Cloudflare Access AUD or team domain is required.

Create a dedicated Google OAuth **Web application** client for sign-in (separate from the YouTube publishing client). Set the exact authorized redirect URI to `APP_ORIGIN/auth/google/callback`. Configure the consent screen and add the owner as a test user if required.

In Cloudflare **Settings → Runtime variables and secrets (Production)**, configure:

| Name | Type | Value |
|---|---|---|
| OWNER_EMAIL | Variable | Exact authorized owner email |
| APP_ORIGIN | Variable | Production workers.dev HTTPS origin, no trailing slash |
| LOGIN_GOOGLE_CLIENT_ID | Variable | Login OAuth client ID |
| LOGIN_GOOGLE_CLIENT_SECRET | Secret | Login OAuth client secret |
| SESSION_SECRET | Secret | 32 cryptographically random bytes encoded as base64url (43 characters) |

Generate the session secret privately with `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`. Never commit it or the Google client secret. Keep `keep_vars: true` in Wrangler. Build-time variables do not configure the running application.

Deploy the updated main branch, verify the active version, and only then remove legacy Cloudflare Access protection specifically for this Worker/hostname. Do not alter other applications. The backend remains fail-closed if configuration is missing, and protects all private assets and owner API routes. Test the owner login, a different Google account, anonymous API and media access, and logout before adding real credentials or media.

OpenShorts uses an independent `WORKER_TOKEN` (at least 32 random characters) for the restricted upload endpoint. No public Codespace port or Cloudflare Access service token is needed in the Google-only configuration.

## 3 — Storage is OPT-IN (R2 may bill)
By default **no R2 binding**, scheduler paused, no video upload. R2 requires subscription and can charge for storage/operations above included usage. No billing activation is performed by this source. If you do not accept this risk, stop after verifying access; choose a no-overage alternative storage backend before proceeding. R2 binding adapter here requires Standard private bucket, not public r2.dev. See https://developers.cloudflare.com/r2/pricing/ and https://developers.cloudflare.com/r2/get-started/ .

If explicitly accepted, enable R2 on Cloudflare dashboard, create private Standard bucket `postforge-private-media`, then uncomment the `r2_buckets` line in wrangler.jsonc (remove the leading `// ` only; leave comment above intact). Deploy again. Upload max 80 MB, reserved DB capacity 1 GB default (not a hard account billing cap). Limit includes uploads in progress and excludes deleted. Never upload via another route to the same bucket. Monthly storage and operation costs still depend on account-wide use; monitor billing. If upload interrupted after reservation, admin repair must reconcile R2 object and D1 state; never mark deleted before verifying object deletion.

## 4 — YouTube web OAuth
Use Google Cloud Console, enable YouTube Data API v3, consent screen and test user. Create new **Web application** OAuth client (not Desktop JSON) with exact authorized redirect URI `APP_ORIGIN/api/oauth/callback`. Set the following secrets using interactive Wrangler commands (do not paste values into source or chat):

```bash
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
npx wrangler secret put ENCRYPTION_KEY
npx wrangler secret put WORKER_TOKEN
```
Generate ENCRYPTION_KEY once (32 random bytes, base64url) and WORKER_TOKEN separately (32+ random chars). On your own terminal:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```
Run twice, keep the generated values privately; losing the encryption key makes existing encrypted OAuth credentials and sessions unreadable. PostForge session cookies stay in the browser; the YouTube callback is an authenticated browser navigation with single-use state and PKCE. Connect YouTube in Connections. Google testing refresh tokens can expire after seven days; reconnect as needed. Upload visibility/permissions are subject to your API project and Google policy; start with private. See https://developers.google.com/youtube/data/guides/authentication and https://developers.google.com/youtube/data/guides/using_resumable_upload_protocol .

## 5 — First live acceptance test
1. In private Library import an owned 10–30 second MP4, review playback and approve. Confirm unauthenticated direct media URL cannot play.
2. Connect YouTube. Schedule private, made-for-kids truthfully, 2–5 min in future. Enable scheduler manually. Cron runs every minute; one 4 MiB chunk per invocation and status verification at 5-minute intervals. Actual timing may be delayed; never promise exact time. Verify Worker logs and YouTube Studio. For 80 MB the sequential chunk strategy can take 20+ min (more with other jobs). This is best-effort, not exact publication at due time. Private means private upload, not public posting.
3. Confirm status changes to published only after YouTube reports uploadStatus=processed. If multiple destinations selected, manual destinations remain pending until the owner confirms actual publishing. Cleanup only after all targets published/cancelled and at least one published; pause also pauses automatic cleanup. File removed, metadata retained. Verify R2 and D1.
4. Test missing permissions, token expiry, duplicate schedule, interrupted upload, cancel before dispatch, retries, service-only credential, and storage limit. Uncertain resumable session remains review; never start a fresh upload blindly. If Google session expires or returns permanent failure, reconcile in Studio manually; this release does not automate remote recovery.
5. Only after these tests use real content. Verify CPU limits on Workers Free. If cron CPU exceeds Free limit, do not upgrade automatically; adjust chunk size or revisit architecture. `npx wrangler tail` for logs; no secrets logged by this app.

## 6 — OpenShorts connector (manual invocation, portable)
Copy `connectors/send-clip.sh` and `connectors/curl-auth.sh` together into the same OpenShorts folder. If using `heartbeat.sh`, keep it alongside the same helper. The helper sends auth headers through curl stdin configuration, not command arguments. Export the following as secrets in the compute environment: `POSTFORGE_API_URL` (origin only), `POSTFORGE_WORKER_TOKEN`, `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET` (if Access Service Auth enabled). No public Codespace port required.

```bash
bash send-clip.sh /path/to/clip.mp4
```
A 2xx JSON response contains media id and state; the SHA-256 request ID deduplicates repeated delivery. Review in PostForge. Do not delete local files until transfer is confirmed and preview verified. Not wired to the renderer yet; automatic batch hook is next. Use Codespaces for permitted development/test workloads only.

## 7 — Manual publishers and next phases
TikTok, Instagram, Facebook: choose platforms, schedule, open queue details, download MP4 and copy caption, publish through official platform, confirm only after actual posting. No claim of API automation. Original v8.1 adapters and API contract are reference only (`docs/`); port each official API separately after OAuth/permissions and proof of concept. TikTok Direct Post approval and draft workflow require special handling. The old UI's local scan, analytics, multi-platform token entry, custom landing and local API are not fully ported. Final art direction is a separate milestone.

## 8 — Tests and operational limits
`npm test` (Node 22+, built-in SQLite). Mock tests exercise auth fail-closed, upload and preview, review, quota, schedule, manual confirmation and deletion, YouTube OAuth and resumable publishing. They are not live tests. Live deployment and Google login must be verified separately. Logs/monitoring, remote backups, bulk upload concurrency, exact scheduling and full platform adapters remain release gates.

Development roadmap and acceptance gates: [docs/DEVELOPMENT-PLAN.md](docs/DEVELOPMENT-PLAN.md).

Batch 02 adds the Command Center, grouped navigation, command palette, notification feed and job monitor. See [development plan](docs/DEVELOPMENT-PLAN.md). Browser checks run in Actions against mock API fixtures; production credentials are never used.

Publishing safety slice 03A: see [development plan](docs/DEVELOPMENT-PLAN.md). Channel binding is single-account and persists across disconnect; no automatic account switching.

Batch 03B: multi-account YouTube, channel selector and immutable post targets. Read rollback limitations in docs/STUDIO-API.md before deploying an older worker.

Batch 03C: opt-in pre-upload, account pause and job history. Local pause does not cancel remote publication schedules. See docs/STUDIO-API.md.

Batch 03D adds experimental official Meta Reels integration, with explicit per-post activation. See docs/STUDIO-API.md for configuration and limitations.

Batch 03E adds experimental opt-in TikTok Inbox via approved API and verified media domain. No Direct Post. See docs/STUDIO-API.md before enabling.

Batch 03F: local publishing monitor, WIB per-account new-job caps and TikTok token refresh. Provider quotas and production permissions remain external verification gates. See docs/STUDIO-API.md.

Batch 04A: redesigned Content Studio composer with platform tabs, preview, counters and preflight. No change to provider activation or scheduling semantics.

Batch 04B: paginated media library, virtual collections, grid/list and metadata inspector. See docs/STUDIO-API.md.

Batch 04C: opt-in cloud autosave, workspace recovery and version history, separate from actual publishing jobs.

Batch 04D: reusable publishing presets and hashtag sets, literal variables, preview, favorites, JSON import/export. Applying publishing presets never schedules or publishes.

Batch 04E: resumable multipart browser upload manager, multi-file drag/drop, media-to-collection and composer drag/drop. R2 remains private; files require review. See API docs for session expiry and recovery.

Batch 04F: asset sidecars, variant metadata, recycle bin, attachment and bulk collection drag/drop, and explicit expired upload maintenance. R2 remains disabled by default.

Batch 05A: database-backed month/week/day Content Planner with filtering and guarded date drag/drop. R2 configuration unchanged.

Batch 05B: draft backlog, time-slot drag/drop, confirmed bulk scheduling and media-to-composer scheduling. R2 unchanged.

Batch 05C: recurring WIB slot templates, exception dates, weekday drag/drop and advisory next-slot search. No automatic publication.

0.6.3: opt-in atomic scheduling limits, CSV preview and bulk dates, missed schedule recovery, WIB planner. R2 unchanged.

Batch 06A: [Windows agent foundation](connectors/AGENT.md), local inventory and scoped heartbeat only. R2 remains opt-in.

Batch 06B–06F: opt-in resumable agent ingest and linear workflow builder with condition drag/drop, private draft actions, dry run and bounded history. R2 remains opt-in; actual Windows/R2 validation pending.
