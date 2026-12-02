#!/usr/bin/env bash
set -euo pipefail
[[ $# = 1 && -d "$1" ]] || { echo "Usage: bash sync-clips.sh /path/to/render-output" >&2; exit 1; }
DIR=$(cd -- "$(dirname -- "$0")" && pwd)
fail=0
while IFS= read -r -d '' file; do
  # Do not send a file currently being written; run again after rendering completes.
  a=$(stat -c '%s:%Y' -- "$file")
  sleep 2
  [[ "$a" == "$(stat -c '%s:%Y' -- "$file")" ]] || { echo "Skipping active render: $file"; continue; }
  bash "$DIR/send-clip.sh" "$file" || fail=1
done < <(find "$1" -type f -iname '*.mp4' -print0)
exit "$fail"
