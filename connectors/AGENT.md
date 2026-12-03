# OpenShorts Windows Agent 06A (0.7.0)

Diagnostics and inventory foundation only. No upload, remote media registration, scheduling or publication. The existing watch-output.py remains unchanged; do not run it to test this release. Transfer, server receipt verification and durable transfer leases follow in 06B.

1. In Workers & OpenShorts, open Kelola Windows Agents, enroll a unique worker ID, and privately store the one-time token. Revocation/rotation invalidates it; heartbeat is its only scope.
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

Top-level MP4 only by default, recursive opt-in. Symlinks/reparse points and linked ancestors rejected. Traversal capped at 1,000 entries per scan and four ffprobe calls each scan, 20 seconds each. Large directories may need splitting; not exhaustive at cap. Size/mtime is a heuristic, not proof of completion. Probe failures are needs_review; retry explicitly. Ready means locally probed and storage available, not uploaded. Blocked_storage means local candidate without confirmed storage. 80 MB max or smaller configured/server limit. No source deletion or modification, no filenames/paths/secrets sent in heartbeat. No hashing, sidecars, transfer receipts or auto-start yet. User's actual Windows host and authenticated production heartbeat untested.

Tests: python -m unittest discover -s tests -p test_windows_agent.py; npm run check; npm test. Linux CI temp directories and mocked probes/network; Chromium mocked API. 
