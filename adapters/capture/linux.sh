#!/usr/bin/env bash
# Linux desktop app capture adapter. Wayland (grim) or X11 (scrot/import).
#
#   adapters/capture/linux.sh before "Window Title" .wrap/<cycle>/media
set -euo pipefail

LABEL="${1:?usage: linux.sh <before|after> <window-title-or-class> <outdir>}"
TITLE="${2:?window title or class}"
OUTDIR="${3:-.wrap/current/media}"

[[ -n "${WAYLAND_DISPLAY:-}${DISPLAY:-}" ]] || { echo "no display — run under a session, or start Xvfb" >&2; exit 1; }
mkdir -p "$OUTDIR"
FILE="$OUTDIR/linux-$LABEL.png"

if [[ -n "${WAYLAND_DISPLAY:-}" ]] && command -v grim >/dev/null; then
  if command -v slurp >/dev/null && [[ -n "${WRAP_REGION:-}" ]]; then
    grim -g "$WRAP_REGION" "$FILE"
  else
    grim "$FILE"
  fi
elif command -v xdotool >/dev/null && command -v import >/dev/null; then
  WID=$(xdotool search --name "$TITLE" | head -1)
  [[ -n "$WID" ]] || { echo "no window matching '$TITLE'" >&2; exit 1; }
  xdotool windowactivate "$WID"; sleep 0.5
  import -window "$WID" "$FILE"
elif command -v scrot >/dev/null; then
  scrot -u "$FILE"
else
  echo "need grim (Wayland) or xdotool+imagemagick / scrot (X11)" >&2; exit 1
fi

echo "  $LABEL  $TITLE  →  $FILE" >&2
echo "$FILE"
