#!/usr/bin/env bash
# Android capture adapter.
#
#   adapters/capture/android.sh before com.example.app dark .wrap/<cycle>/media
set -euo pipefail

LABEL="${1:?usage: android.sh <before|after> <package> <appearance> <outdir> [deeplink] [serial]}"
PACKAGE="${2:?package name}"
APPEARANCE="${3:-light}"
OUTDIR="${4:-.wrap/current/media}"
DEEPLINK="${5:-}"
SERIAL="${6:-}"

command -v adb >/dev/null || { echo "adb not found — install Android platform-tools" >&2; exit 1; }
mkdir -p "$OUTDIR"
ADB=(adb); [[ -n "$SERIAL" ]] && ADB=(adb -s "$SERIAL")

"${ADB[@]}" wait-for-device

# Demo mode pins the status bar. Without it the clock, battery and signal
# differ between halves and every pair reports a status-bar change.
"${ADB[@]}" shell settings put global sysui_demo_allowed 1
"${ADB[@]}" shell am broadcast -a com.android.systemui.demo -e command enter >/dev/null
"${ADB[@]}" shell am broadcast -a com.android.systemui.demo -e command clock -e hhmm 0941 >/dev/null
"${ADB[@]}" shell am broadcast -a com.android.systemui.demo -e command battery -e plugged false -e level 100 >/dev/null
"${ADB[@]}" shell am broadcast -a com.android.systemui.demo -e command network -e wifi show -e level 4 >/dev/null
"${ADB[@]}" shell am broadcast -a com.android.systemui.demo -e command notifications -e visible false >/dev/null

# Animations mid-flight make a screenshot non-deterministic.
for s in window_animation_scale transition_animation_scale animator_duration_scale; do
  "${ADB[@]}" shell settings put global "$s" 0
done

# NOT `a && b || c`: if the dark-mode command fails, that form silently runs
# the light-mode branch too, and the capture is mislabelled rather than failing.
if [[ "$APPEARANCE" == "dark" ]]; then
  "${ADB[@]}" shell "cmd uimode night yes" >/dev/null
else
  "${ADB[@]}" shell "cmd uimode night no" >/dev/null
fi
sleep 1

"${ADB[@]}" shell am force-stop "$PACKAGE" || true
if [[ -n "$DEEPLINK" ]]; then
  "${ADB[@]}" shell am start -a android.intent.action.VIEW -d "$DEEPLINK" "$PACKAGE" >/dev/null
else
  "${ADB[@]}" shell monkey -p "$PACKAGE" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1 || true
fi
sleep 3

FILE="$OUTDIR/android-$LABEL-$APPEARANCE.png"
"${ADB[@]}" exec-out screencap -p > "$FILE"
echo "  $LABEL  $PACKAGE · $APPEARANCE  →  $FILE" >&2
echo "$FILE"
