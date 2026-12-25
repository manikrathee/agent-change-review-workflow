#!/usr/bin/env bash
# macOS app and menu bar capture adapter.
#
#   adapters/capture/macos.sh before com.example.app window .wrap/<cycle>/media
#   adapters/capture/macos.sh before com.example.app menubar .wrap/<cycle>/media
#
# Needs a logged-in GUI session and Screen Recording permission, so it cannot
# run on a CI runner. `wrap doctor` says so up front.
set -euo pipefail

LABEL="${1:?usage: macos.sh <before|after> <bundle-id> <window|menubar|region> <outdir> [appearance]}"
BUNDLE_ID="${2:?bundle id}"
MODE="${3:-window}"
OUTDIR="${4:-.wrap/current/media}"
APPEARANCE="${5:-}"

[[ "$(uname)" == "Darwin" ]] || { echo "macOS only" >&2; exit 1; }
mkdir -p "$OUTDIR"

# Screen Recording permission cannot be granted from a script. Without it
# screencapture returns a picture of the desktop wallpaper instead of the
# window, which looks like a successful capture — so check first.
if ! screencapture -x -t png -T 0 /tmp/.wrap-permcheck.png 2>/dev/null; then
  echo "screencapture failed — grant Screen Recording in System Settings > Privacy & Security" >&2
  exit 1
fi
rm -f /tmp/.wrap-permcheck.png

if [[ -n "$APPEARANCE" ]]; then
  # Takes effect for newly drawn windows; apps already running may need a restart.
  if [[ "$APPEARANCE" == "dark" ]]; then
    osascript -e 'tell app "System Events" to tell appearance preferences to set dark mode to true'
  else
    osascript -e 'tell app "System Events" to tell appearance preferences to set dark mode to false'
  fi
  sleep 1
fi

FILE="$OUTDIR/macos-$LABEL-$MODE${APPEARANCE:+-$APPEARANCE}.png"

case "$MODE" in
  window)
    open -b "$BUNDLE_ID" 2>/dev/null || true
    sleep 1
    # Fix the window geometry, or the pair differs in size and the diff is noise.
    osascript -e "tell application \"System Events\" to tell (first process whose bundle identifier is \"$BUNDLE_ID\") to set position of window 1 to {100, 100}" 2>/dev/null || true
    osascript -e "tell application \"System Events\" to tell (first process whose bundle identifier is \"$BUNDLE_ID\") to set size of window 1 to {1200, 800}" 2>/dev/null || true
    sleep 1
    WIN_ID=$(osascript -e "tell application \"System Events\" to tell (first process whose bundle identifier is \"$BUNDLE_ID\") to get value of attribute \"AXWindowNumber\" of window 1" 2>/dev/null || echo "")
    if [[ -n "$WIN_ID" && "$WIN_ID" != "missing value" ]]; then
      screencapture -x -o -l "$WIN_ID" "$FILE"
    else
      # No window id available: fall back to the known rect we just set.
      screencapture -x -R 100,100,1200,800 "$FILE"
    fi
    ;;
  menubar)
    # The hardest case. An open NSMenu or popover is an overlay window that
    # window-targeted capture usually misses entirely, so capture the screen
    # region instead. Width 520 from the right edge covers a typical status
    # item plus an open panel; widen it for a bigger popover.
    SCREEN_W=$(osascript -e 'tell application "Finder" to get bounds of window of desktop' | awk -F', ' '{print $3}')
    X=$(( SCREEN_W - 520 ))
    screencapture -x -R "${X},0,520,420" "$FILE"
    ;;
  region)
    screencapture -x -R "${WRAP_REGION:?set WRAP_REGION=x,y,w,h}" "$FILE"
    ;;
  *) echo "unknown mode: $MODE" >&2; exit 1 ;;
esac

echo "  $LABEL  $MODE${APPEARANCE:+ · $APPEARANCE}  →  $FILE" >&2
echo "$FILE"
