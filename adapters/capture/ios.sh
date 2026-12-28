#!/usr/bin/env bash
# iOS / iPadOS capture adapter.
#
#   adapters/capture/ios.sh before "iPhone 17 Pro" dark .wrap/<cycle>/media \
#     [bundle-id] [deeplink]
#
# Requires macOS with Xcode. Nothing here runs on Linux — `wrap doctor` reports
# that before you start, rather than letting you discover it after the work.
#
# Apple publishes no man page or reference docs for simctl; `xcrun simctl help
# <sub>` is the only authoritative source and it changes between Xcode versions.
# The flags below are documented-as-of-Xcode-26; anything this script is unsure
# of, it probes rather than assumes. Run `--probe` to dump the live flag lists
# into the handoff when a flag here has rotted.
set -euo pipefail

if [[ "${1:-}" == "--probe" ]]; then
  # Converts guesses into fact on a real machine. Worth pasting into the
  # handoff's environment record when anything below misbehaves.
  xcrun xcodebuild -version
  for sub in io ui status_bar privacy; do
    echo "=== simctl $sub ==="; xcrun simctl "$sub" help 2>&1 || true
  done
  exit 0
fi

LABEL="${1:?usage: ios.sh <before|after> <device> <appearance> <outdir> [bundle-id] [deeplink]}"
DEVICE="${2:?device name, e.g. 'iPhone 17 Pro'}"
APPEARANCE="${3:-light}"
OUTDIR="${4:-.wrap/current/media}"
BUNDLE_ID="${5:-}"
DEEPLINK="${6:-}"

# Opt-in because it destroys simulator data. Strongly recommended between the
# two halves: without it the "after" run inherits the "before" run's onboarding
# flag, keychain, caches and UserDefaults, and the pair diverges for reasons
# that have nothing to do with the diff.
WRAP_ERASE="${WRAP_ERASE:-0}"
# Space-separated privacy services to pre-grant, e.g. "photos location notifications".
# A permission dialog that fires in one half only lands on one screenshot.
WRAP_GRANT="${WRAP_GRANT:-}"

command -v xcrun >/dev/null || { echo "xcrun not found — install Xcode" >&2; exit 1; }
mkdir -p "$OUTDIR"
slug() { echo "$1" | tr '[:upper:] ' '[:lower:]-' | tr -cd 'a-z0-9-'; }

# Resolve by name every run. `booted` is ambiguous the moment a matrix has more
# than one device up, and a hardcoded UDID rots across machines.
UDID=$(xcrun simctl list devices available --json | python3 -c '
import json,sys
want = sys.argv[1]
data = json.load(sys.stdin).get("devices", {}) or {}
for runtime, devs in data.items():
    for dev in devs or []:
        if dev.get("name") == want and dev.get("isAvailable"):
            print(dev.get("udid","")); raise SystemExit
raise SystemExit("no available simulator named " + want)
' "$DEVICE")
[[ -n "$UDID" ]] || { echo "could not resolve a UDID for '$DEVICE'" >&2; exit 1; }
echo "  device: $DEVICE ($UDID)" >&2

if [[ "$WRAP_ERASE" == "1" ]]; then
  xcrun simctl shutdown "$UDID" 2>/dev/null || true
  xcrun simctl erase "$UDID"
fi

# `boot` returns before the device is usable — a screenshot taken straight
# after it can be a black or still-loading frame. bootstatus -b boots if needed
# and blocks until ready.
xcrun simctl bootstatus "$UDID" -b >/dev/null

# Must come AFTER boot: status_bar only applies to a running device. Flags are
# camelCase and case-sensitive; --wifibars silently fails.
xcrun simctl status_bar "$UDID" override \
  --time "9:41" \
  --dataNetwork wifi --wifiMode active --wifiBars 3 \
  --cellularMode active --cellularBars 4 \
  --batteryState charged --batteryLevel 100

xcrun simctl ui "$UDID" appearance "$APPEARANCE"

# Dynamic Type: the accepted value strings for `ui content_size` are not
# documented anywhere current, so treat a failure as "this axis is unavailable
# on this toolchain" and let the caller record an evidence gap — never fail the
# whole capture over it.
if [[ -n "${WRAP_TEXT_SIZE:-}" ]]; then
  if ! xcrun simctl ui "$UDID" content_size "$WRAP_TEXT_SIZE" 2>/dev/null; then
    echo "  note: content_size '$WRAP_TEXT_SIZE' rejected by this Xcode — capturing at default" >&2
    echo "        run 'adapters/capture/ios.sh --probe' to see the accepted values" >&2
  fi
fi

for svc in $WRAP_GRANT; do
  [[ -n "$BUNDLE_ID" ]] && xcrun simctl privacy "$UDID" grant "$svc" "$BUNDLE_ID" 2>/dev/null \
    || echo "  note: could not pre-grant '$svc' (check 'simctl privacy help')" >&2
done

if [[ -n "$BUNDLE_ID" ]]; then
  # Cold launch in both halves, or the pair differs by warm-start state.
  xcrun simctl launch --terminate-running-process "$UDID" "$BUNDLE_ID" >/dev/null
  sleep 2
fi
if [[ -n "$DEEPLINK" ]]; then
  xcrun simctl openurl "$UDID" "$DEEPLINK"
  sleep 2
fi

FILE="$OUTDIR/ios-$LABEL-$(slug "$DEVICE")-$APPEARANCE.png"
# --mask=black: the report has a dark background, and `alpha` leaves
# transparent corners that read as rendering artifacts against it.
xcrun simctl io "$UDID" screenshot --type=png --mask=black "$FILE"
[[ -s "$FILE" ]] || { echo "screenshot produced no data" >&2; exit 1; }

echo "  $LABEL  $DEVICE · $APPEARANCE  →  $FILE" >&2
echo "$FILE"
