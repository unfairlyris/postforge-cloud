#!/usr/bin/env bash
set -euo pipefail
: "${POSTFORGE_API_URL:?Set HTTPS PostForge origin}"
: "${POSTFORGE_WORKER_TOKEN:?Set upload/heartbeat secret}"
[[ "$POSTFORGE_API_URL" == https://* ]] || exit 1
[[ $# -ge 2 ]] || { echo 'Usage: heartbeat.sh ID STATUS [JOB] [PROGRESS]' >&2; exit 1; }
# Python safely serializes arbitrary status/job text; no credentials in JSON.
payload=$(python3 -c 'import json,sys; d=dict(id=sys.argv[1],status=sys.argv[2],job=sys.argv[3]); d["progress"]=float(sys.argv[4]) if sys.argv[4] else None; print(json.dumps(d))' "$1" "$2" "${3:-}" "${4:-}")
source "$(dirname "${BASH_SOURCE[0]}")/curl-auth.sh"
auth_config=$(pf_auth_config)
printf '%s\n' "$auth_config" | curl -q --config - --silent --show-error --fail-with-body --max-time 20 \
 -H 'Content-Type: application/json' --data-binary "$payload" \
 "${POSTFORGE_API_URL%/}/api/v1/worker/heartbeat"
echo
