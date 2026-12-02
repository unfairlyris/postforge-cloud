#!/usr/bin/env bash
set -euo pipefail
: "${POSTFORGE_API_URL:?Set POSTFORGE_API_URL (https://your-worker.workers.dev)}"
: "${POSTFORGE_WORKER_TOKEN:?Set POSTFORGE_WORKER_TOKEN via secret}"
[[ "$POSTFORGE_API_URL" == https://* ]] || { echo 'HTTPS required' >&2; exit 1; }
[[ $# == 1 && -f "$1" && "$1" == *.mp4 ]] || { echo 'Usage: bash send-clip.sh video.mp4' >&2; exit 1; }
file=$1
name=$(basename "$file" | tr -c 'a-zA-Z0-9._-' '_' | sed 's/_$//')
sha=$(sha256sum "$file" | cut -d' ' -f1)
extra=()
if [[ -n ${CF_ACCESS_CLIENT_ID:-} && -n ${CF_ACCESS_CLIENT_SECRET:-} ]]; then
  extra=(-H "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID" -H "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET")
fi
# No redirect following: never forward credentials to another host.
curl --silent --show-error --fail-with-body --max-time 300 \
  -H "Authorization: Bearer $POSTFORGE_WORKER_TOKEN" "${extra[@]}" \
  -H 'Content-Type: application/octet-stream' -H "X-Filename: $name" -H "X-Upload-Id: $sha" \
  --data-binary "@$file" "${POSTFORGE_API_URL%/}/api/v1/worker/upload"
echo
