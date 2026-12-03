# PostForge Cloud 0.2.0 — Studio extension
This is an additive release. Existing Google owner authentication, YouTube publishing and D1 schema remain intact. Small bounded workspace records use namespaced keys in the existing settings table; no extra migration is required. For large catalogs, move metadata and templates to dedicated paginated tables before increasing limits.

## What is implemented
- Publishing Queue with paginated history and audit, ideas without media, caption templates, video metadata and tags, library sorting.
- Explicit local composer draft save (browser only; no tokens stored), applying templates/ideas, navigation for 13 sections.
- Owner-managed read-only API keys (random 32 bytes, SHA-256 digest stored, displayed once, revoke old key for rotation).
- Worker heartbeat (existing upload token), live status inferred from last report; call from the compute host, no automatic OpenShorts hook yet.
- On-demand YouTube channel verification and cumulative Data API statistics for up to 50 stored remote video IDs. Existing youtube.readonly scope; reconnect if needed. Not Analytics API watch time/retention.
- Workflow matching dry run for tag and clip score; no automated publishing rules execute.
- Cleanup now defaults OFF. Enable explicitly only with an archive. Deleted upload hashes can be reused.
- Preferences store daily target and reporting timezone; these do not enforce scheduling limits or change browser-local scheduling yet.

## API
All browser endpoints require owner session and same-origin POST.
- GET /api/studio: bounded workspace records and counts.
- POST /api/studio: kind idea/template/metadata/rule/key/prefs, action save/delete; id as appropriate.
- GET /api/studio/history?page=0: 50 posts, media and audit records per page.
- POST /api/studio/youtube: on-demand live Data API snapshot.
Machine endpoints (no browser session):
- GET /api/v1/status, /api/v1/media?page=0, /api/v1/posts?page=0: Authorization: Bearer pf_... (read-only key).
- POST /api/v1/worker/upload and /api/v1/worker/heartbeat: Authorization: Bearer WORKER_TOKEN, separate from read-only key.
- Heartbeat JSON: {"id":"openshorts","status":"rendering","job":"clip-42","progress":42}. Report every 30–60s while the worker runs; offline after 120s. Run connectors/heartbeat.sh on the compute host. No background process is installed.
Never expose keys in source/logs. Revoke if lost. Do not use service keys to access owner routes.

## Known limitations
TikTok, Instagram, Facebook remain manual. No approved platform credentials are configured here. No AI provider, full social analytics, automatic workflow execution, upload progress, multi-account publishing, or backup archive service. R2 binding is still opt-in and billing is unchanged. Frontend tests use mock DOM/API, not real browser. Verify production separately.

Official YouTube Data API:
https://developers.google.com/youtube/v3/docs/channels/list
https://developers.google.com/youtube/v3/docs/videos/list

## Composer and planner update
Monthly/weekly planner and per-platform agenda filtering. Composer supports separate title and caption per selected platform; blank overrides use common metadata. Queue CSV exports loaded/filtered records only (not complete database). All platform metadata is still subject to adapter support and account permissions.

## 0.3.0 additions
- Bulk approve/reject/cancel/schedule, max 25 records; per-record results, rights confirmation and explicit audience for new drafts. Drag scheduled/manual cards to a date in the planner; confirmation required.
- Active workflow rules create up to 5 private drafts per execution, for approved media with no active post. First matching rule wins. Cron checks every five minutes while scheduler is enabled and storage is bound. Owner can run rule manually. Drafts never auto-publish; review rights and audience before scheduling.
- JSON backup pages: 100 records per category; no tokens or media binaries. Restore only new ideas/templates (max 25), never overwrite or restore scheduled jobs. Not a disaster-recovery backup.
- AI Studio uses optional Worker secret OPENAI_API_KEY and variable OPENAI_MODEL. Calls https://api.openai.com/v1/responses only on explicit owner request; charges may apply. No provider enabled automatically. Review generated metadata before publishing.
- YouTube Analytics: enable YouTube Analytics API in Google project, set ENABLE_YOUTUBE_ANALYTICS=1, reconnect YouTube for yt-analytics.readonly scope. Reports are channel-wide, daily 7/30/90 days; no fabricated metrics. https://developers.google.com/youtube/analytics/reference/reports/query
- Dark theme stored in browser. TikTok/Meta, multi-account, actual backup of media, and automated render hook remain incomplete.

### Optional OpenShorts folder watcher
Run `python connectors/watch-output.py <finished-output-directory>` on the compute host with `POSTFORGE_API_URL` and `POSTFORGE_WORKER_TOKEN` set privately. Requires curl. Watches top-level MP4 files only; use an explicitly selected finished-output folder. Existing finished files are eligible, and size/mtime must remain unchanged for 120s by default. Receipts persist locally. Never deletes source media; retry on next scan. This is a separate process, not a render hook, and cannot run when the compute host is off. Test with a dedicated folder first.

## 0.3.1 stabilization
Bulk operations use a single conditional D1 batch; failed guards are reported per record. Rule execution scans bounded pages via a round-robin cursor, creates private drafts for each matching target with no previous post (including cancelled), and keeps the five-draft limit. Dashboard cards use aggregate DB counts. JSON is bounded to 256 KiB, restore UI splits ide/template records into batches of eight and reports partial progress. This is not a production validation. See DEVELOPMENT-PLAN.md for acceptance gates.

## 0.4.0 Command Center
GET /api/studio/center returns database aggregates, upcoming windows, current alerts and a bounded audit-derived notification feed. POST /api/studio/notifications with `{ids:[...],read:true|false}` persists up to 400 read IDs. GET /api/studio/jobs?page=0&status=all&platform=all&q= returns 25 active jobs plus total; no OAuth/session secrets. All require owner session; mutation requires same origin. Dashboard completed24 is based on local published state updated within 24h, including manual confirmations, not independently verified publication. No new DB migration. Browser suite uses mocked network, not production. Full notification history and durable execution timeline are later batches.

## 0.4.1 publishing safety
POST /api/studio/account/verify verifies the currently connected YouTube channel. Existing encrypted legacy token is verified and pinned on use. Reconnect only to the same channel; disconnect leaves the identity binding in place and is blocked while active YouTube jobs exist. POST /api/post/reconcile {id,remoteId,confirm:true} verifies a review job against existing video on the pinned channel and expected privacy; never uploads. Expired sessions require manual inspection; no blind restart. Published local state means processed with matching privacy, not necessarily public. Existing historical rows without remote evidence remain unverified. No migration or new paid services. Multi-account and platform adapters remain pending.

## 0.4.2 YouTube multi-account
POST /api/oauth/start accepts mode legacy (default), add, or reconnect with accountId. Additional channels must be verified and unique; reconnect must match the target. POST /api/oauth/disconnect and /api/studio/account/verify accept accountId (legacy default). GET /api/studio returns public account metadata, never tokens. POST /api/draft and /api/schedule accept accountId for YouTube. Existing and rule-created jobs use legacy unless an explicit target was stored. New post mapping in settings is transactional and immutable; bulk scheduling checks target token. Existing media/platform uniqueness remains. Analytics stays default-only; no new platform adapters. Do not roll back to pre-0.4.2 worker while additional-account jobs are active (old scheduler would ignore target mappings). Pause scheduler and reconcile/cancel additional-account jobs first. No new DB migration.

## 0.4.3 Advanced publishing
POST /api/studio/job/preupload {id,enabled,confirm:true} only applies to scheduled public YouTube posts without session/remote ID and lease. Opt in per post; up to 1 hour lead, at least 60 seconds to initialize; sends private + publishAt; verify remote schedule and public status. Disable before editing; remote schedules are NOT cancelled by local pause/abandon. Check YouTube Studio before creating a replacement. POST /api/studio/account/pause {accountId,paused} controls local dispatch. GET /api/studio/job/history?id= returns latest 50 recorded job events; audit is best effort. D1 durable job state remains source of truth, default one job per tick; optional PUBLISH_JOBS_PER_TICK=2 sequential, not performance-tested. No new queue or paid resources. Permanent errors enter review; transient/quota errors bounded retries; expired upload sessions never blindly restart. Rollback after native scheduled uploads requires reconciling remote schedules first.

## 0.4.4 Meta Reels (experimental, opt-in)
Configure Worker secret META_APP_SECRET and vars META_APP_ID, META_LOGIN_CONFIG_ID, META_GRAPH_VERSION (e.g. v27.0 if supported by your app), using Facebook Login for Business with user access token configuration. Exact redirect URI: APP_ORIGIN/api/studio/meta/callback. Configure permissions pages_show_list, pages_read_engagement, pages_manage_posts, instagram_basic, instagram_content_publish as applicable; additional permissions and App Review depend on account roles/app configuration. Instagram professional account must be linked to a Page. Login from Settings then choose Page or linked Instagram; first 25 Pages, selection expires after 10 minutes. Reconnect by selecting same account. Tokens encrypted, expiry requires reconnect. Create public manual post then explicitly activate Meta API in detail and select account. This permits public publishing when scheduler runs. Existing manual jobs unchanged. Direct binary upload from private R2 to validated rupload.facebook.com; intent persisted before create/upload/publish, ambiguous results stop for review, never blindly repeat. Inspect provider before abandoning/replacing. No remote cancellation or reconciliation UI. Cancelled started Meta jobs retain media under automatic cleanup. Do not roll back to older worker with Meta jobs active. Official references: https://www.postman.com/meta/facebook/request/rgkn91u/1-create-reel and https://github.com/fbsamples/reels_publishing_apis/tree/main/insta_reels_publishing_api_sample . Live eligibility, codec requirements, upload compatibility and publication must be tested separately. Caption for Instagram is currently bounded to 2200 characters; video file max remains PostForge limit.

## 0.4.5 TikTok Inbox (experimental)
Configure TIKTOK_CLIENT_KEY and secret TIKTOK_CLIENT_SECRET only after Login Kit and Content Posting Upload API permissions have been approved. Exact redirect URI: APP_ORIGIN/api/studio/tiktok/callback. Requested scopes are user.info.basic and video.upload. This is Inbox upload, not Direct Post; do not present it as autonomous publishing. The creator must finish caption, privacy, and posting in TikTok. App eligibility and original-content rights must be checked.
Verify the domain or URL prefix in TikTok Developer portal, then explicitly set TIKTOK_VERIFIED_MEDIA_ORIGIN to the exact HTTPS APP_ORIGIN. R2 stays private. TikTok receives a random capability URL under /api/tiktok-media/ for one approved media/job, expires in one hour, uses GET/HEAD and byte ranges, and is revoked when status indicates inbox, completion or failure. No browsing/listing or owner-session bypass for any other route. Treat these URLs like bearer credentials: disable/redact request path logging for this route, never share them publicly. Only digest stored as lookup key. Access is denied if job is not active. Expired capability rows may remain until maintenance; they cannot authorize downloads. If provider rejects domain, use manual workflow.
Settings: login or reconnect the same account. Access tokens are encrypted, capped to 24h expiry; explicit login again is required, no refresh token stored yet. Choose an existing manual TikTok post and explicitly consent to send to Inbox; no legacy jobs automatically activated. GET /api/studio/tiktok returns account metadata; POST /start, /disconnect, /enable, /resume-status under that prefix (owner session and origin required). Status-only resume allowed after reconnect on known publish ID; ambiguous initialization stops for review and cannot be retried automatically. PUBLISH_COMPLETE means provider confirms user finished posting; final privacy is not verified. SEND_TO_USER_INBOX is not published. No remote cancellation; inspect Inbox before abandoning/replacing. Do not roll back while API jobs are active. Source: https://developers.tiktok.com/docs/en/content-posting-api-reference-upload-video , https://developers.tiktok.com/docs/en/content-posting-api-reference-get-video-status , https://developers.tiktok.com/docs/en/content-posting-api-media-transfer-guide .
