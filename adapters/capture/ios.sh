#!/usr/bin/env bash
# iOS / iPadOS capture adapter.
#
#   adapters/capture/ios.sh before "iPhone 17 Pro" dark .wrap/<cycle>/media
#
# Requires macOS with Xcode. Nothing here runs on Linux — `wrap doctor` reports
# that before you start, rather than letting you discover it after the work.
set -euo pipefail

LABEL="${1:?usage: ios.sh <before|after> <device> <appearance> <outdir> [bundle-id] [deeplink]}"
DEVICE="${2:?device name, e.g. 'iPhone 17 Pro'}"
APPEARANCE="${3:-light}"
OUTDIR="${4:-.wrap/current/media}"
BUNDLE_ID="${5:-}"
DEEPLINK="${6:-}"

command -v xcrun >/dev/null || { echo "xcrun not found — install Xcode" >&2; exit 1; }
mkdir -p "$OUTDIR"

slug() { echo "$1" | tr '[:upper:] ' '[:lower:]-' | tr -cd 'a-z0-9-'; }
UDID=$(xcrun simctl list devices available --json \
  | python3 -c "
import json,sys
want=sys.argv[1]
d=json.load(sys.stdin)['devices']
for runtime, devs in d.items():
    for dev in devs:
        if dev['name']==want and dev.get('isAvailable'):
            print(dev['udid']); raise SystemExit
raise SystemExit('no available simulator named '+want)
" "$DEVICE")

echo "  device: $DEVICE ($UDID)" >&2
xcrun simctl bootstatus "$UDID" -b >/dev/null 2>&1 || xcrun simctl boot "$UDID"
xcrun simctl bootstatus "$UDID" -b >/dev/null

# Determinism. Without the status-bar override the clock and battery differ
# between the two halves, and a diff reports a change in the status bar on
# every single pair.
xcrun simctl status_bar "$UDID" override \
  --time "09:41" \
  --dataNetwork wifi --wifiMode active --wifiBars 3 \
  --cellularMode active --cellularBars 4 \
  --batteryState charged --batteryLevel 100
xcrun simctl ui "$UDID" appearance "$APPEARANCE"

if [[ -n "$BUNDLE_ID" ]]; then
  xcrun simctl terminate "$UDID" "$BUNDLE_ID" 2>/dev/null || true
  xcrun simctl launch "$UDID" "$BUNDLE_ID" >/dev/null
  sleep 2
fi
if [[ -n "$DEEPLINK" ]]; then
  xcrun simctl openurl "$UDID" "$DEEPLINK"
  sleep 2
fi

FILE="$OUTDIR/ios-$LABEL-$(slug "$DEVICE")-$APPEARANCE.png"
xcrun simctl io "$UDID" screenshot --type png "$FILE"
echo "  $LABEL  $DEVICE · $APPEARANCE  →  $FILE" >&2
echo "$FILE"
