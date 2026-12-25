# Capturing evidence, per platform

`handoff.json` is identical on every platform. Only the capture differs. Run
`wrap doctor` first — it tells you which of the following is actually available
where you are standing.

Runnable adapters live in `adapters/capture/`. The commands below are what they
run, documented so you can drive them by hand when an adapter does not fit.

## The protocol, which never changes

Both halves of a pair come from one run, with everything held constant except
the change:

```bash
git stash push --include-untracked
git checkout "$BASE_REF" --quiet
<build> && <capture --label before>
git checkout - --quiet && git stash pop
<build> && <capture --label after>
npx tsx scripts/wrap.ts pair .wrap/<cycle>
```

A pair where the two halves came from different sessions, different fixtures or
different clocks is worse than no pair: it costs the reviewer the time to work
out that the difference is noise, and it costs the report its credibility.

---

## Web

`adapters/capture/web.ts` (Playwright).

```bash
npx tsx adapters/capture/web.ts --surface app --label before --cycle <id>
```

It pins `locale`, `timezoneId`, `colorScheme`, `deviceScaleFactor` and
`reducedMotion`, waits for `networkidle` and for `document.fonts.ready`, and
hides every `mask` selector in both halves.

Defaults worth knowing: `deviceScaleFactor` is **1** and `fullPage` is
**false**. A 2x full-page shot of a long page is ~4MB, and twenty of those
exceed what the report can inline. Override per surface via
`matrix.scale` / `matrix.fullPage` when you need them.

Under Claude Code the Chrome MCP tools (`mcp__claude-in-chrome__computer`,
`gif_creator`) are the better path when the flow needs real sign-ins — a
staging preview behind basic auth, for instance. The adapter is the portable
path that Codex and CI can also run.

## CLI

`adapters/capture/cli.ts`.

```bash
npx tsx adapters/capture/cli.ts --surface cli --label before --cycle <id>
```

The evidence is the literal output of each declared command, with colour
intact. Three things it handles that a naive `cmd > file` does not:

1. **Colour in a non-tty.** A pipe is not a terminal, so most tools disable
   colour and the captured "before" has none to compare. It sets
   `FORCE_COLOR=1`, `CLICOLOR_FORCE=1`, `TERM=xterm-256color`, and prefers
   `script -qec` for a real pty.
2. **Stripping the pty's own noise.** `script` emits cursor-positioning and
   erase-line sequences that are not program output; left in, every line
   carries a meaningless `\x1b[1G\x1b[0K` prefix. Only SGR (colour, weight) is
   kept. `script` also appends a lone trailing backslash, which is removed —
   but only when `script` was used, so a program whose output genuinely ends in
   a backslash is not altered.
3. **Normalising what differs every run.** Timestamps, durations, PIDs and
   absolute paths become placeholders. Versions and commit SHAs are **not**
   normalised by default: a version bump inside a cycle is a real change to
   help text, and blanking it hides exactly what the reviewer should see. Opt
   in with `matrix.normaliseAlso: ["versions", "shas"]`, and add project
   patterns with `matrix.normalise: ["<regex>"]`.

A non-zero exit is captured, not treated as failure — error formatting is UI
too.

A recording is owed only when the change is interactive or progressive. For
that, [VHS](https://github.com/charmbracelet/vhs) is the most deterministic
option:

```
# demo.tape
Output demo.gif
Set FontSize 16
Set Width 1000
Set Height 600
Type "mytool build"
Enter
Sleep 3s
```

```bash
vhs demo.tape
```

## TUI

Same adapter, but a captioned recording is required rather than optional — a
TUI is a layout that changes over time, and one frame of it tells the reviewer
almost nothing.

## iOS / iPadOS

`adapters/capture/ios.sh`. **macOS with Xcode only** — nothing here runs on
Linux CI, and `wrap doctor` says so before you start.

```bash
adapters/capture/ios.sh before "iPhone 17 Pro" dark .wrap/<id>/media com.example.app
```

The determinism step that matters most:

```bash
xcrun simctl status_bar "$UDID" override \
  --time "09:41" --batteryState charged --batteryLevel 100 \
  --dataNetwork wifi --wifiMode active --wifiBars 3
xcrun simctl ui "$UDID" appearance dark
```

Without the status-bar override the clock differs between halves and every
single pair reports a change in the status bar. `09:41` is the conventional
choice.

Getting to a specific screen: `simctl launch` with launch arguments, or
`simctl openurl` for a deep link. For anything deeper, an XCUITest target that
emits attachments is the honest answer — scripting a flow from the shell alone
does not survive layout changes.

Recording is `xcrun simctl io <udid> recordVideo --codec h264 out.mp4`, stopped
with SIGINT; it is less reliable than stills and tends to fail on CI runners.

## Android

`adapters/capture/android.sh`.

```bash
adapters/capture/android.sh before com.example.app dark .wrap/<id>/media
```

Pin the status bar with SystemUI demo mode, or you get the same per-pair noise
as iOS:

```bash
adb shell settings put global sysui_demo_allowed 1
adb shell am broadcast -a com.android.systemui.demo -e command enter
adb shell am broadcast -a com.android.systemui.demo -e command clock -e hhmm 0941
adb shell am broadcast -a com.android.systemui.demo -e command battery -e plugged false -e level 100
adb shell am broadcast -a com.android.systemui.demo -e command notifications -e visible false
```

Also zero the three animation scales — a shot taken mid-transition is
non-deterministic:

```bash
for s in window_animation_scale transition_animation_scale animator_duration_scale; do
  adb shell settings put global "$s" 0
done
```

Screenshot is `adb exec-out screencap -p > shot.png` (`exec-out`, not `shell`,
or the binary gets mangled by line-ending translation).

## macOS app

`adapters/capture/macos.sh`.

```bash
adapters/capture/macos.sh before com.example.app window .wrap/<id>/media dark
```

- `screencapture -x -o -l <window-id>` captures one window without its shadow.
  `-x` silences the shutter sound.
- Fix the window geometry first via AppleScript, or the pair differs in size
  and the whole diff is noise.
- **Screen Recording permission cannot be granted from a script.** Without it
  `screencapture` returns a picture of the desktop instead of the window, which
  looks like a successful capture. The adapter probes for this first and fails
  loudly rather than producing a convincing wrong answer.

## Menu bar / status item

The hardest surface, and the one most likely to be captured wrongly.

An open `NSMenu` or popover is an overlay window that window-targeted capture
usually misses entirely — you get the app's main window, or nothing. Region
capture of a computed rect is the reliable path:

```bash
screencapture -x -R "$((SCREEN_W - 520)),0,520,420" out.png
```

Two shots are owed, not one: the **status item** in its normal state, and the
**open panel**. A change to the panel is invisible in a shot of the icon, and
reviewers routinely approve the first thinking they have seen the second.

Mask the menu bar clock — it is in frame by definition.

## Windows

`adapters/capture/windows.ps1`, via .NET `CopyFromScreen`. Capture at a fixed
DPI awareness setting; a pair taken at different DPI scales diffs as entirely
changed.

## Linux desktop

`adapters/capture/linux.sh`. Wayland uses `grim` (plus `slurp` for a region);
X11 uses `xdotool search --name` to find the window and ImageMagick `import
-window`, or `scrot -u`.

The binary existing is not enough: a headless container has ImageMagick and no
display. `wrap doctor` checks for `DISPLAY`/`WAYLAND_DISPLAY` separately for
exactly this reason. For CI, run under `Xvfb`.

## HTTP API

`adapters/capture/api.ts`. No pixels — the contract is what a human reviews.
It captures request + response per endpoint, drops volatile headers (`date`,
`etag`, `x-request-id`, `set-cookie`, …) and sorts JSON keys, so an unordered
serialiser does not read as a contract change.

## Library / no user-facing surface

Declare `"kind": "library"`. wrap then expects the diff and test output and
does not ask for screenshots. This is the honest way to say "there is nothing
to look at" — better than leaving a surface undeclared and having every verify
run complain.

---

## CI reality, by platform

| surface | headless CI? |
|---|---|
| web | yes — Playwright in a container |
| cli / tui | yes — VHS and `script` both work headless |
| api | yes |
| android | yes, with KVM (`reactivecircus/android-emulator-runner`) |
| ios | macOS runners only; stills work, recording is flaky |
| macos / menubar | **no** — needs a logged-in GUI session and Screen Recording permission |
| windows | Windows runners, with a desktop session |
| linux-desktop | only under Xvfb |

Where CI cannot capture, that is not a failure to hide. Mark the surface
`"skip": "<reason>"`, or record it in `evidenceGaps[]`. A named gap costs
nothing; a silent one costs the report its credibility.
