# OpenShorts Windows Agent (0.7.1)

Discovery and inventory by default; optional multipart ingest is available only when explicitly enabled in BOTH enrollment and local config. No scheduling or publication. The legacy watcher remains unchanged.

1. In Workers & OpenShorts, open Kelola Windows Agents, enroll a unique worker ID, and privately store the one-time token. Revocation/rotation invalidates it. Heartbeat is default; choose ingest permission explicitly if needed.
2. Clone/download the repo. Use Python 3.11 and ffprobe on PATH. Copy connectors/agent.config.example.json to a private config location. Set the exact Worker HTTPS origin and explicitly confirmed final-output folder. Keep allow_upload false. No token in JSON.
3. From the repo directory in PowerShell, choose a private writable location for the database (contains local paths). Run:

    python connectors/windows-agent.py --config agent.json --db agent.sqlite3 doctor
    python connectors/windows-agent.py --config agent.json --db agent.sqlite3 scan --dry-run
    .\connectors\start-agent.ps1 -Config agent.json -Database agent.sqlite3

The wrapper prompts securely and clears the process environment on exit. Alternatively set POSTFORGE_AGENT_TOKEN securely in the process environment (not in command history) and use run or run --once. No system policy, firewall, service, administrator or Task Scheduler changes. Stop with Ctrl+C.

    python connectors/windows-agent.py --config agent.json --db agent.sqlite3 status
    python connectors/windows-agent.py --config agent.json --db agent.sqlite3 pause
    python connectors/windows-agent.py --config agent.json --db agent.sqlite3 resume
    python connectors/windows-agent.py --config agent.json --db agent.sqlite3 retry
    python connectors/windows-agent.py --config agent.json --db agent.sqlite3 export-diagnostics

One run process per DB. Pause stops new scans (current scan may finish); heartbeat continues. Retry requeues probe failures for stability checking. Status/diagnostics aggregate counts only. Doctor checks configuration and ffprobe (exit 2 if unavailable). Dry-run scans without inventory writes or networking. Run --once performs one scan and heartbeat cycle; multiple observations separated by the stability window are required.

Top-level MP4 only by default, recursive opt-in. Symlinks/reparse points and linked ancestors rejected. Traversal capped at 1,000 entries per scan and four ffprobe calls each scan, 20 seconds each. Large directories may need splitting; not exhaustive at cap. Size/mtime is a heuristic, not proof of completion. Probe failures are needs_review; retry explicitly. Ready means locally probed and storage available, not uploaded. Blocked_storage means local candidate without confirmed storage. 80 MB max or smaller configured/server limit. No source deletion or modification, no filenames/paths/secrets sent in heartbeat. No sidecars or auto-start yet. User's actual Windows host and authenticated production heartbeat untested.

Tests: python -m unittest discover -s tests -p test_windows_agent.py; npm run check; npm test. Linux CI temp directories and mocked probes/network; Chromium mocked API. 

## Opt-in ingest (06B)
After owner explicitly enables R2 and verifies storage, rotate/enroll the agent with ingest permission, and set allow_upload true in the local configuration. Both gates plus a successful heartbeat are required. Default stays false. Scoped endpoints reuse the private multipart protocol. Agent computes SHA-256 per 5 MiB chunk, persists transfer attempts/lease/checkpoint in SQLite, resumes from authoritative server offset, verifies completed receipt and never deletes source. Five attempts maximum before owner review (permanent auth/validation errors stop earlier); retry command resets failures. Pause takes effect at next checkpoint; stale lease expires after 20 minutes. Dedup within agent ID and manifest, not across agents or browser. Server session expiry requires owner cancellation via Upload Manager. Do not enable on this user's instance until R2 is approved. No sidecar sync, no auto service installation; production Windows/R2 transfer untested. Ready inventory count includes files with transfer receipts; transferred/retrying are separate subsets.

## 0.7.2 — Agent hardening (06G.1)
Status and redacted diagnostics distinguish ingest capability from local opt-in and report aggregate transfer error categories, never raw provider text or file paths. Pausing at a checkpoint does not consume retry attempts. Transient retries use jitter and honor Retry-After (bounded to 24 hours); invalid/ambiguous receipts require explicit review. The current configured folder scope is rechecked before transfer. Existing SQLite databases gain an additive error table; no source deletion. Existing agent card shows transfer review count without a new panel. Sidecar sync and actual Windows/R2 acceptance remain pending.

0.7.3: doctor reports upload capability separately from local opt-in, consistent with status. Windows test fixtures use canonical paths like production config.


## 0.7.4 — Optional sidecar synchronization
Keep allow_sidecars false unless you explicitly want subtitle content and ffprobe metadata sent with opt-in ingest. Exact same-basename lowercase .srt or .vtt sibling only, UTF-8, at most 128,000 bytes / 32,000 UTF-16 units; two siblings, links, invalid or changed files require review. No local paths sent; owner values never overwritten, only own verified review media accepted. Transfer marked complete locally only after requested sidecar receipt. Retry resumes verified media rather than reuploading; no automatic late sidecar sync, cover or JSON import. Expired completed R2 objects can reconcile; unfinished expired sessions still require explicit owner cancellation. Actual production remains unverified.


## 0.7.5 — Fair discovery and transfer telemetry
Continuous run retains a bounded traversal iterator across scans, reaching later entries rather than restarting at the first 1,000 each time. Traversal restarts after exhaustion or process restart, depth capped at 32; dry-run/once still single bounded page. No link traversal. Active lease telemetry reports only aggregate server-confirmed byte offsets/total and active count; no file path, name or token. Older heartbeat reports have no progress value. Existing agent card shows progress on refresh, not live streaming. Missing media excluded from transfer counts. Persistent scan cursor across restart, bounded missing-record sweep and completion markers remain open.


## 0.7.6 — Optional expired multipart recovery
Set recover_expired=true in local config only if you want same-agent, same-manifest expired multipart sessions restarted. Default false. A verified completed object always reconciles before restart; mismatched objects, active locks or unconfirmed aborts require review. Only the expired multipart session is aborted; no completed object, local source or other agent session is deleted. Restart uses existing media reservation and re-uploads from server-confirmed zero offset. No actual production acceptance yet.


## 0.7.7 — Persistent discovery checkpoint
Continuous run uses the existing local SQLite control table to save a root-scope hash and ordinal after processing a bounded page. Restart replays at most one page per scan until the saved position is reached; changed directory ordering may cause repeats or skips until the next wrap. Root configuration changes invalidate the checkpoint. Missing-record checks are paginated locally (1,000 per scan). No file paths or checkpoints are sent to the cloud. Dry-run remains read-only. Real Windows host acceptance pending.

0.7.27 cloud: run --once intentionally keeps a stateless bounded page so repeated one-shot invocations do not stall during restart replay. Continuous mode retains checkpoints.


## 0.7.8 — Late subtitle sync
With both allow_upload and allow_sidecars enabled, one already-receipted unchanged media item per scan is checked for a late SRT/VTT sibling. Two matching observations separated by stable_seconds are required; only subtitle content is sent, using the existing scoped sidecar endpoint, never a new media upload. Acknowledged subtitle changes, unsafe files or server conflicts require local review. SQLite tracks digest, lease, retry and review separately from video transfer. Status/export diagnostics report aggregate late_sidecar_review. Owner-approved/trashed media still rejects agent sidecar changes. Retry command resets review for another check but does not overwrite an acknowledged subtitle. No production acceptance yet.
