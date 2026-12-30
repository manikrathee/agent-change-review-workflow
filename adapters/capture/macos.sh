#!/usr/bin/env bash
# macOS app and menu bar capture adapter.
#
#   adapters/capture/macos.sh before com.example.app window  .wrap/<id>/media [dark]
#   adapters/capture/macos.sh before com.example.app menubar .wrap/<id>/media [dark]
#   adapters/capture/macos.sh before com.example.app popover .wrap/<id>/media [dark]
#
# Needs a logged-in GUI session AND Screen Recording permission. Neither exists
# on a CI runner — `wrap doctor` says so up front.
set -euo pipefail

LABEL="${1:?usage: macos.sh <before|after> <bundle-id> <window|menubar|popover|region> <outdir> [appearance]}"
BUNDLE_ID="${2:?bundle id}"
MODE="${3:-window}"
OUTDIR="${4:-.wrap/current/media}"
APPEARANCE="${5:-}"

[[ "$(uname)" == "Darwin" ]] || { echo "macOS only" >&2; exit 1; }
mkdir -p "$OUTDIR"

# ---------------------------------------------------------------------------
# Screen Recording permission.
#
# This CANNOT be checked by running screencapture and testing its exit status.
# Without permission screencapture still exits 0 and still writes a PNG — of
# the desktop wallpaper, with every window missing. A capture that looks
# entirely successful and contains none of the app is the worst failure this
# tool can have, so preflight the TCC state properly instead.
#
# CGPreflightScreenCaptureAccess() is the real answer; reach it through swift,
# which is present wherever Xcode or the CLT are.
# ---------------------------------------------------------------------------
permission_state() {
  if command -v swift >/dev/null 2>&1; then
    swift -e 'import CoreGraphics
print(CGPreflightScreenCaptureAccess() ? "granted" : "denied")' 2>/dev/null && return
  fi
  echo "unknown"
}

case "$(permission_state)" in
  denied)
    cat >&2 <<'MSG'
Screen Recording permission is NOT granted for the process running this script.

screencapture will still exit 0 and still write a PNG — of the desktop
wallpaper, with every window missing. That is why this script refuses rather
than capturing.

Grant it to the terminal/agent binary in:
  System Settings > Privacy & Security > Screen & System Audio Recording

On macOS 26.1+ a plain (non-bundled) executable may never appear in that list
even though it still works once granted — grant the enclosing app (Terminal,
iTerm, the agent's app bundle) instead. To start over:
  sudo tccutil reset ScreenCapture
MSG
    exit 1
    ;;
  unknown)
    echo "  warn: cannot preflight Screen Recording permission (no swift)." >&2
    echo "        If the capture shows only the desktop wallpaper, that is why." >&2
    ;;
esac

if [[ -n "$APPEARANCE" ]]; then
  if [[ "$APPEARANCE" == "dark" ]]; then
    osascript -e 'tell app "System Events" to tell appearance preferences to set dark mode to true'
  else
    osascript -e 'tell app "System Events" to tell appearance preferences to set dark mode to false'
  fi
  sleep 2   # some apps redraw lazily; a shot taken too soon catches the old theme
fi

FILE="$OUTDIR/macos-$LABEL-$MODE${APPEARANCE:+-$APPEARANCE}.png"
SCREEN_W=$(osascript -e 'tell application "Finder" to get bounds of window of desktop' | awk -F', ' '{print $3}')

# Find a window id by owning process and approximate size. Menus and popovers
# carry no title, so title matching cannot find them — size is the only handle.
find_window_by_size() {
  local min_w="$1" min_h="$2"
  python3 - "$BUNDLE_ID" "$min_w" "$min_h" <<'PY' 2>/dev/null || true
import subprocess, sys
bundle, min_w, min_h = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
try:
    from Quartz import CGWindowListCopyWindowInfo, kCGWindowListOptionOnScreenOnly, kCGNullWindowID
except Exception:
    sys.exit(0)
for w in CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly, kCGNullWindowID) or []:
    b = w.get('kCGWindowBounds') or {}
    if b.get('Width', 0) >= min_w and b.get('Height', 0) >= min_h:
        print(w.get('kCGWindowNumber', '')); break
PY
}

case "$MODE" in
  window)
    open -b "$BUNDLE_ID" 2>/dev/null || true
    sleep 1
    # Fix geometry first, or the pair differs in size and the diff is all noise.
    for prop in "set position of window 1 to {100, 100}" "set size of window 1 to {1200, 800}"; do
      osascript -e "tell application \"System Events\" to tell (first process whose bundle identifier is \"$BUNDLE_ID\") to $prop" 2>/dev/null || true
    done
    sleep 1
    WIN_ID=$(osascript -e "tell application \"System Events\" to tell (first process whose bundle identifier is \"$BUNDLE_ID\") to get value of attribute \"AXWindowNumber\" of window 1" 2>/dev/null || echo "")
    if [[ -n "$WIN_ID" && "$WIN_ID" != "missing value" ]]; then
      screencapture -x -o -l "$WIN_ID" "$FILE"
    else
      # Fall back to the rect we just set, rather than guessing.
      screencapture -x -R 100,100,1200,800 "$FILE"
    fi
    ;;

  menubar)
    # Region capture, deliberately. Two reasons window-targeted capture fails
    # here: on macOS 26 the status-item and menu windows are not listed under
    # the owning app's process, so searching for them by process finds nothing;
    # and an anchored panel is a separate window from the one you'd target, so
    # a window capture silently omits the thing you wanted. Status items sit at
    # NSStatusWindowLevel (25), above the menu bar itself at 24.
    #
    # 520x420 from the right edge covers a typical status item plus an open
    # panel. Override with WRAP_REGION when the panel is wider.
    REGION="${WRAP_REGION:-$(( SCREEN_W - 520 )),0,520,420}"
    screencapture -x -R "$REGION" "$FILE"
    ;;

  popover)
    # A popover IS its own window and CAN be captured with -l once you have its
    # id — but it has no title, so it must be found by size. Needs pyobjc; falls
    # back to the menubar region if unavailable.
    POP_ID=$(find_window_by_size "${WRAP_POPOVER_MIN_W:-200}" "${WRAP_POPOVER_MIN_H:-200}")
    if [[ -n "$POP_ID" ]]; then
      screencapture -x -o -l "$POP_ID" "$FILE"
    else
      echo "  note: no popover window found by size — falling back to region capture" >&2
      screencapture -x -R "${WRAP_REGION:-$(( SCREEN_W - 520 )),0,520,420}" "$FILE"
    fi
    ;;

  region)
    screencapture -x -R "${WRAP_REGION:?set WRAP_REGION=x,y,w,h}" "$FILE"
    ;;

  *) echo "unknown mode: $MODE" >&2; exit 1 ;;
esac

[[ -s "$FILE" ]] || { echo "capture produced no data" >&2; exit 1; }
echo "  $LABEL  $MODE${APPEARANCE:+ · $APPEARANCE}  →  $FILE" >&2
echo "$FILE"
