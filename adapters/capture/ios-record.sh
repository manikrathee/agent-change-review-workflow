#!/usr/bin/env bash
# iOS flow recording. Separate from ios.sh because stopping a recording
# correctly is the whole problem.
#
#   adapters/capture/ios-record.sh <udid> <out.mov> -- <command driving the app...>
#
# recordVideo runs until interrupted and has no `stop` subcommand. It must be
# stopped with SIGINT and then WAITED ON: the container's moov atom is written
# during shutdown, so SIGTERM/SIGKILL — or `killall` with no signal — leaves an
# unplayable file that looks like a successful capture.
set -euo pipefail

UDID="${1:?usage: ios-record.sh <udid> <out.mov> -- <cmd...>}"
OUT="${2:?output path, .mov}"
shift 2
[[ "${1:-}" == "--" ]] && shift

# h264 over the hevc default: hevc is likelier to fail to decode in whatever
# renders the review report.
xcrun simctl io "$UDID" recordVideo --codec=h264 --mask=black --force "$OUT" &
REC_PID=$!
cleanup() { kill -INT "$REC_PID" 2>/dev/null || true; wait "$REC_PID" 2>/dev/null || true; }
trap cleanup EXIT

sleep 1
if [[ $# -gt 0 ]]; then "$@"; else sleep 5; fi

kill -INT "$REC_PID" 2>/dev/null || true
wait "$REC_PID" 2>/dev/null || true
trap - EXIT

# A failed recording must never fail the cycle — but it must not be reported as
# evidence either. Check, then let the caller record a gap.
if [[ ! -s "$OUT" ]]; then
  echo "  recording produced no data — record an evidenceGaps[] entry instead" >&2
  exit 2
fi
if command -v ffprobe >/dev/null; then
  DUR=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$OUT" 2>/dev/null || echo "")
  echo "  recorded ${DUR:-unknown}s → $OUT" >&2
else
  echo "  recorded → $OUT (install ffprobe to verify it is not truncated)" >&2
fi
echo "$OUT"
