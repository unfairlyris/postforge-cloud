# PostForge Cloud / 0.1.0

Private single-owner studio. Cloud migration of PostForge v8.1: keeps the original icon and workflow (media, review, scheduled posts, publishing), replaces local Python/SQLite/DPAPI with Workers/D1/AES-GCM. The public legal site remains at https://unfairlyris.github.io/postforge/. The private UI is an interim functional workspace, not the final visual direction.

**Release status:** foundation + YouTube cloud adapter candidate. Offline integration tests use SQLite, simulated R2, Access JWT and Google responses; real Cloudflare and Google execution is NOT verified. TikTok, Instagram and Facebook are manual queues, not automatic adapters yet. Old tokens and databases are not migrated. OpenShorts connector is explicit file transfer; automatic render hooks are pending.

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

## 2 — Access (mandatory)
In Cloudflare dashboard > Workers & Pages > postforge-cloud > Access (or Zero Trust > Access > Applications), protect the production workers.dev hostname. Create an Allow policy for **your exact email only** (not Everyone or an email domain). Use email OTP or Google identity provider with MFA. Keep session duration short. See https://developers.cloudflare.com/workers/configuration/cloudflare-access/ . Copy the application's AUD and your Access team domain (`yourteam.cloudflareaccess.com`), and edit `wrangler.jsonc` vars:

- OWNER_EMAIL: your exact allowed email
- ACCESS_TEAM_DOMAIN: hostname only, without https:// or slash
- ACCESS_AUD: actual Access app audience
- APP_ORIGIN: actual workers.dev URL origin, without trailing slash

Deploy again. Access signs JWT; application validates RS256 signature, issuer, audience, expiry and owner email before static assets/API. POST also checks same origin. Test incognito and an unauthorized account. A header alone is insufficient. If Access fails to pass JWT, do not disable checks; inspect the official guide and configuration.

For OpenShorts create a dedicated Cloudflare Access Service Token and Service Auth policy limited to the worker upload endpoint when available. If using a whole-host service policy, application still denies service token to every owner route. Set independent `WORKER_TOKEN` (32+ random characters). Do not expose owner endpoints through a Bypass policy. Both Access and app credentials must be tested.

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
Run twice, keep the generated values privately; losing the encryption key makes existing encrypted OAuth credentials and sessions unreadable. Access cookies stay in browser; callback is an authenticated browser navigation with single-use state and PKCE. Do not bypass Access for it. Connect YouTube in Connections. Google testing refresh tokens can expire after seven days; reconnect as needed. Upload visibility/permissions are subject to your API project and Google policy; start with private. See https://developers.google.com/youtube/data/guides/authentication and https://developers.google.com/youtube/data/guides/using_resumable_upload_protocol .

## 5 — First live acceptance test
1. In private Library import an owned 10–30 second MP4, review playback and approve. Confirm unauthenticated direct media URL cannot play.
2. Connect YouTube. Schedule private, made-for-kids truthfully, 2–5 min in future. Enable scheduler manually. Cron runs every minute; one 4 MiB chunk per invocation and status verification at 5-minute intervals. Actual timing may be delayed; never promise exact time. Verify Worker logs and YouTube Studio. For 80 MB the sequential chunk strategy can take 20+ min (more with other jobs). This is best-effort, not exact publication at due time. Private means private upload, not public posting.
3. Confirm status changes to published only after YouTube reports uploadStatus=processed. If multiple destinations selected, manual destinations remain pending until the owner confirms actual publishing. Cleanup only after all targets published/cancelled and at least one published; pause also pauses automatic cleanup. File removed, metadata retained. Verify R2 and D1.
4. Test missing permissions, token expiry, duplicate schedule, interrupted upload, cancel before dispatch, retries, service-only credential, and storage limit. Uncertain resumable session remains review; never start a fresh upload blindly. If Google session expires or returns permanent failure, reconcile in Studio manually; this release does not automate remote recovery.
5. Only after these tests use real content. Verify CPU limits on Workers Free. If cron CPU exceeds Free limit, do not upgrade automatically; adjust chunk size or revisit architecture. `npx wrangler tail` for logs; no secrets logged by this app.

## 6 — OpenShorts connector (manual invocation, portable)
Copy `connectors/send-clip.sh` to OpenShorts. Export the following as secrets in the compute environment: `POSTFORGE_API_URL` (origin only), `POSTFORGE_WORKER_TOKEN`, `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET` (if Access Service Auth enabled). No public Codespace port required.

```bash
bash send-clip.sh /path/to/clip.mp4
```
A 2xx JSON response contains media id and state; the SHA-256 request ID deduplicates repeated delivery. Review in PostForge. Do not delete local files until transfer is confirmed and preview verified. Not wired to the renderer yet; automatic batch hook is next. Use Codespaces for permitted development/test workloads only.

## 7 — Manual publishers and next phases
TikTok, Instagram, Facebook: choose platforms, schedule, open queue details, download MP4 and copy caption, publish through official platform, confirm only after actual posting. No claim of API automation. Original v8.1 adapters and API contract are reference only (`docs/`); port each official API separately after OAuth/permissions and proof of concept. TikTok Direct Post approval and draft workflow require special handling. The old UI's local scan, analytics, multi-platform token entry, custom landing and local API are not fully ported. Final art direction is a separate milestone.

## 8 — Tests and operational limits
`npm test` (Node 22+, built-in SQLite). Mock tests exercise auth fail-closed, upload and preview, review, quota, schedule, manual confirmation and deletion, YouTube OAuth and resumable publishing. They are not live tests. No deployment from this package has been performed. Logs/monitoring, remote backups, bulk upload concurrency, exact scheduling and full platform adapters remain release gates.
