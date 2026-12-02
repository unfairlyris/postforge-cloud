# PostForge v7 — Local API

No hosted publishing gateway. The dashboard, HTTP API, queue and database run locally using Python 3.11+ standard library. Source files included. Publishing still calls the destination's official internet API directly and requires your own authorized OAuth configuration. There is no universal offline API that can publish to remote social networks without authorization/internet.

## Start and upgrade (Windows)
1. Stop PostForge only (Ctrl+C). Back up its `data` directory privately.
2. Extract this ZIP into `D:\AI-CLIPPER\`, overwrite application files, preserve `data` and `03-Final`.
3. Double click `D:\AI-CLIPPER\PostForge\START-POSTFORGE.bat`. No extra Python packages, Docker, WSL or administrator access needed.
4. From Settings connect official accounts. For details see README.md (official connector setup inherited from v4).
5. In Settings > Local Publishing API > Buat API key, copy the generated `pf_...` key once. Store it securely. Rotate/disable from Settings whenever needed. The database stores a SHA-256 hash, not the API key. This key is separate from social OAuth credentials.

Migration from v5: existing gateway-associated database/history is preserved. Pending schedules are moved to review and the scheduler paused, if v5 schema or gateway credential is detected. Verify existing jobs on the original provider before creating new local jobs. Remote gateway tasks are not polled or sent again by v6. Existing gateway.py or gateway.secret left on disk by a merge is not used by v6; after backing up and resolving any remaining remote jobs, revoke the old provider key and remove those files if no longer needed. Resume the scheduler only after reviewing pending posts. No gateway or external publishing service is imported by v6.

## Platform support
- YouTube: official desktop OAuth, video upload. Google Data API quota and channel restrictions apply.
- Instagram: Meta Graph API resumable upload to a connected professional account; may need manual final confirmation if container processing exceeds the initial wait.
- Facebook: Meta Graph API Reels upload to an authorized Page, not a personal profile.
- TikTok: official Upload to Inbox or Direct Post endpoint. Inbox requires manual publication and caption in TikTok; Direct Post requires approved video.publish access, explicit privacy and consent. Approved app/scope required even for this. TikTok's Direct Post guidelines explicitly disallow private/team-only upload utilities; this app does not attempt to bypass those requirements.

## Local HTTP API
Base: `http://127.0.0.1:8090/api/local/v1`
Header: `Authorization: Bearer pf_...`
Requests with browser Origin headers are rejected; use local scripts/backend clients. API is off until a key is created. Machine API key cannot access the browser session, settings, or OAuth credentials. It can queue uploads to already-connected accounts, so treat it as a secret. Do not expose localhost through tunnels or port forwarding. Restrict Windows folder permissions when using shared RDP.

| Method | Path | Purpose |
|---|---|---|
| GET | /status | Local connection and scheduler status (stored credentials, not live permission validation) |
| GET | /tiktok/creator | Live creator information for Direct Post (requires video.publish) |
| GET | /sources | List permitted source files |
| GET | /media | List imported videos |
| GET | /posts | List up to 500 newest queue records/statuses |
| POST | /import | Import existing file in configured source/final folder, SHA-256 dedupe |
| POST | /publish | Create draft, schedule, or immediate queue entries for multiple platforms |

POST bodies are JSON. `/publish` requires a media_id, title (max 100 characters), platforms list, rights=true. Optional caption (max 5000 UTF-8 bytes), mode (draft/now/schedule), privacy (private/public/unlisted). Sending now/schedule additionally requires confirmed=true, connected destination accounts, and public visibility for Meta. Schedule requires a future Unix timestamp (seconds). The response is a queue receipt, not confirmation of publication. Scheduler processes sequentially when running and not paused. Duplicate queue entries are rejected atomically.

## PowerShell example (draft only; no public upload)
```powershell
$api = 'http://127.0.0.1:8090/api/local/v1'
$secure = Read-Host 'PostForge local API key' -AsSecureString
$headers = @{Authorization='Bearer ' + [System.Net.NetworkCredential]::new('', $secure).Password}
Invoke-RestMethod "$api/status" -Headers $headers
$files = Invoke-RestMethod "$api/sources" -Headers $headers
$files | Select-Object name,path
# Choose a completed source clip and replace the path below.
$body = @{path='D:\AI-CLIPPER\OpenShorts\output\YOUR-COMPLETED-CLIP.mp4'} | ConvertTo-Json
$m = Invoke-RestMethod "$api/import" -Headers $headers -Method Post -ContentType 'application/json' -Body $body
$draft = @{media_id=$m.id;title='My reviewed clip';caption='My reviewed caption';platforms=@('youtube','tiktok','instagram','facebook');privacy='public';mode='draft';rights=$true}
Invoke-RestMethod "$api/publish" -Headers $headers -Method Post -ContentType 'application/json' -Body ($draft | ConvertTo-Json)
Invoke-RestMethod "$api/posts" -Headers $headers
```
The example assumes you hold publishing rights. Review drafts in PostForge before sending. For a **new** clip, mode=now plus confirmed=true queues each selected destination; for existing drafts use the UI to send them instead of creating duplicates. For n8n use HTTP Request nodes (Bearer header and JSON). No OpenShorts source patch is included; integration is available via this local HTTP API or manual import.

## Verification
See QA-V6.md. Local HTTP endpoints tested against real Python server/SQLite. Existing direct connectors are inherited, not live-tested. No assertion that a stored token grants posting permission. No guaranteed all-four public direct publishing.

Official TikTok rules: https://developers.tiktok.com/docs/en/content-sharing-guidelines
Official YouTube: https://developers.google.com/youtube/data/guides/uploading_a_video
Official Meta: https://developers.facebook.com/docs/graph-api/

## TikTok v7 options
`/publish` accepts `tiktok_options` as a JSON object. Omit it or use `{"mode":"inbox"}` for legacy inbox behavior. For Direct Post, fetch `/tiktok/creator` first, show the actual creator and video preview to the user, then obtain explicit review of caption, privacy, interaction options, commercial disclosure, music usage and publication consent. Use `mode: "direct"`, `account_id` from creator info, `privacy_level` from the returned options (no default), `consent: true`, `allow_comment`, `allow_duet`, `allow_stitch`, `commercial_disclosure`, `brand_content_toggle`, `brand_organic_toggle`, `is_aigc` as booleans. Example for an explicitly approved private test: `{"mode":"direct","account_id":"<from creator info>","privacy_level":"SELF_ONLY","consent":true}`. This is illustrative; never set consent automatically. `confirmed: true` is also required for now/schedule. The worker revalidates creator capabilities and duration before upload. FFprobe must be on PATH. A draft saved locally resets Direct consent; use composer to review and send. Direct failure never silently falls back to inbox. The local API key cannot grant TikTok scope or bypass audit.
