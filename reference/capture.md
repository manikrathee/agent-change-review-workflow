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

> **Apple publishes no man page or reference docs for `simctl`.** `xcrun simctl
> help <sub>` is the only authoritative source and it changes between Xcode
> versions, so a skill that hardcodes flags will rot. Everything below is
> documented-as-of-Xcode-26 and **has not been executed on real hardware** by
> the people who wrote this file. Run `adapters/capture/ios.sh --probe` on your
> Mac to dump the live flag lists; it takes two minutes and converts the
> UNVERIFIED items below into fact.

### Xcode 27 removed Simulator.app

It is replaced by **Device Hub**. Anything doing `open -a Simulator` is broken
on Xcode 27; use `open "devices://device/open?id=<udid>"`. `simctl` itself is
unaffected and remains fully functional.

### The determinism steps that matter most

```bash
# boot returns BEFORE the device is usable — a screenshot straight after it can
# be a black or still-loading frame.
xcrun simctl bootstatus "$UDID" -b

# AFTER boot: status_bar only applies to a running device.
xcrun simctl status_bar "$UDID" override \
  --time "9:41" \
  --dataNetwork wifi --wifiMode active --wifiBars 3 \
  --cellularMode active --cellularBars 4 \
  --batteryState charged --batteryLevel 100

xcrun simctl ui "$UDID" appearance dark
```

Without the status-bar override the clock differs between halves and every
single pair reports a change. `9:41` is the conventional choice. Flags are
**camelCase and case-sensitive** — `--wifibars` fails silently.

Resolve the UDID by name every run. `booted` is ambiguous the moment a matrix
has more than one device up.

### Screenshots

```bash
xcrun simctl io "$UDID" screenshot --type=png --mask=black out.png
```

`--mask=black` for a review report: `alpha` leaves transparent corners that
read as rendering artifacts against a dark report background, and `ignored`
gives square corners that do not match the device.

### Recordings — stopping one correctly is the whole problem

`adapters/capture/ios-record.sh`. `recordVideo` runs until interrupted and has
no `stop` subcommand:

```bash
xcrun simctl io "$UDID" recordVideo --codec=h264 --mask=black --force out.mov &
REC_PID=$!
# ... drive the app ...
kill -INT "$REC_PID"      # SIGINT, same as Ctrl-C
wait "$REC_PID" || true    # MUST wait: the moov atom is written during shutdown
```

**`kill -INT` then `wait` is mandatory.** SIGTERM, SIGKILL, or `killall`
without a signal leave the container unfinalised and the file unplayable —
which looks exactly like a successful capture until someone tries to play it.
Always check the artifact is non-empty afterwards.

`--codec=h264` over the `hevc` default: hevc is likelier to fail to decode in
whatever renders the report.

### Reset between halves

```bash
xcrun simctl shutdown "$UDID" || true
xcrun simctl erase "$UDID"       # WRAP_ERASE=1 in the adapter
```

Without it the "after" run inherits the "before" run's onboarding flag,
keychain entries, caches and UserDefaults, and the pair diverges for reasons
unrelated to the diff. Also pre-grant privacy permissions
(`simctl privacy <udid> grant <service> <bundle-id>`, `WRAP_GRANT` in the
adapter) — a dialog that fires in one half only lands on one screenshot.

Use a **separate `-derivedDataPath` per half** so neither build is served stale
from the other's cache. Unlike the web path, an iOS app must be fully rebuilt
for the before half; there is no URL to re-point.

### Driving the app to a screen

In order of how little project surgery they need: `simctl openurl` for a deep
link; `simctl launch --terminate-running-process` with launch arguments (and
`SIMCTL_CHILD_*` for environment); then XCUITest with `XCTAttachment`, which
needs a test target and scheme. Maestro is a credible scripted-flow option that
needs no project surgery, though its `launchApp` does not take launch
arguments — drive with `simctl launch` and use Maestro only for taps.

**Do not set appearance from inside a UI test.** `XCUIDevice.shared.appearance`
is silently ignored under `xcodebuild test` on Xcode/iOS 26.2 — the app launches
in light mode with no error. Set it with `simctl ui` from the shell.

### UNVERIFIED — probe, do not assume

- `simctl ui <udid> content_size <value>` — the accepted Dynamic Type value
  strings are not documented anywhere current. The adapter treats a rejection
  as "this axis is unavailable on this toolchain" and records a gap rather than
  failing. `increase_contrast` is likewise unconfirmed.
- `simctl status_bar <udid> clear` — the help string says "Set or clear", so
  `clear` is near-certain, but no source shows it invoked.
- **Locale and timezone have no simctl control.** The simulator follows the host
  Mac, which means **UTC on CI and the developer's zone locally** — so a
  before/after pair split across machines is non-comparable on any screen
  showing a date. Capture both halves on one machine, or pin locale in the
  app's own test fixtures and declare it in the handoff.
- `recordVideo` reliability on CI, and video file sizes. Measure before
  asserting; treat video as best-effort and fall back to a frame sequence.

### Impossible

**Physical-device screenshots from the CLI.** `devicectl` has no screenshot
subcommand — it exposes only a `screenViewingURL` and display geometry. Apple
routes physical-device capture through the Device Hub GUI, and notes that such
captures appear in the device's recent activity. For an automated agent:
**simulator only.** App Store and TestFlight builds also cannot be installed on
a simulator, so a shipped build is not capturable this way.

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

### Screen Recording permission — the silent-failure trap

**Without permission, `screencapture` does not fail.** It exits 0 and writes a
PNG of the desktop wallpaper with every window missing. Apple's own forum
thread on the macOS 26.1 behaviour states it plainly: before granting, "screenshots
show only the desktop background"; after granting, they "capture the full display."

A capture that looks entirely successful and contains none of the app is the
worst failure this tool can have, so the adapter preflights
`CGPreflightScreenCaptureAccess()` (via `swift -e`) and **refuses** rather than
producing a convincing wrong answer. Checking `screencapture`'s exit status —
which an earlier version of this adapter did — tells you nothing.

Two related traps:

- On **macOS 26.1+** a plain, non-bundled executable may never appear in
  System Settings → Privacy & Security → Screen & System Audio Recording, even
  though it works once granted. Grant the enclosing app bundle (Terminal, iTerm,
  the agent's own bundle) instead.
- Reset with `sudo tccutil reset ScreenCapture`.

### Window capture

- `screencapture -x -o -l <window-id>` — one window, no shadow, silent shutter.
- Fix the window geometry via AppleScript first, or the pair differs in size and
  the whole diff is noise.
- Window ids come from `AXWindowNumber` via System Events, or from
  `CGWindowListCopyWindowInfo` for anything System Events cannot see.

### Menu bar / status item — the hardest surface

Region capture, deliberately. Window-targeted capture fails here for two
independent reasons:

1. On **macOS 26 the status-item and menu windows are not listed under the
   owning app's process**, so searching for them by process finds nothing.
2. An anchored panel is **a separate window** from the one you would target, so
   a window capture silently omits the thing you wanted — as one project's fix
   put it, "a capture took the window alone, so an open menu or popover that a
   test finds was missing from its picture."

```bash
screencapture -x -R "$((SCREEN_W - 520)),0,520,420" out.png
```

Status items sit at `NSStatusWindowLevel` (25), above the menu bar itself (24).

**Two shots are owed, not one:** the status item in its normal state, and the
open panel. A change to the panel is invisible in a shot of the icon, and
reviewers routinely approve the first thinking they have seen the second.

Mask the menu bar clock — it is in frame by definition.

**If you need the popover specifically**, it *is* its own window and *can* be
captured with `-l <id>` — but it has no title, so it must be found **by size**,
not by title. The adapter's `popover` mode does this via pyobjc and falls back
to region capture when unavailable.

### CI: no

Not "awkward" — effectively impossible. The permission cannot be granted
non-interactively ("my builds run in GitHub Actions VMs, so I can't manually
grant these permissions, and they block the tests"), the prompt itself blocks
UI tests on macOS 15+, and over VNC to a headless Mac the images "show the
window contents as white or black only... The same problem appears when using
native tools for creating desktop screenshots, like `screencapture`." Runner
images have also shipped periods where screen recordings came out solid green.

Capture macOS surfaces on a real desktop, or mark the surface `skip` with that
reason.

## Windows

`adapters/capture/windows.ps1`.

```powershell
pwsh adapters/capture/windows.ps1 -Label before -Process MyApp -OutDir .wrap/<id>/media
```

> **UNEXECUTED.** Written against documented Win32/.NET behaviour and reviewed,
> never run — there is no Windows in the authoring environment. Treat the first
> run as a debugging session.

Three things that are easy to get wrong:

- **Set DPI awareness first.** Before anything measures or captures, call
  `SetProcessDpiAwarenessContext(PER_MONITOR_AWARE_V2)` (falling back through
  `SetProcessDpiAwareness` and `SetProcessDPIAware` on older Windows). Without
  it Windows lies to the process about coordinates on a scaled display, so the
  capture comes back cropped or scaled — and a pair taken at two different
  scale factors diffs as entirely changed.
- **Pass `PW_RENDERFULLCONTENT` (0x2) to `PrintWindow`.** WPF, UWP and WinUI
  windows are composited rather than GDI-drawn, and without that flag
  `PrintWindow` returns a blank or half-drawn client area. It is ignored on
  older windows, so pass it unconditionally.
- **An interactive desktop session is required.** A service, or an SSH session
  without a desktop, captures black.

Dark mode is `AppsUseLightTheme` / `SystemUsesLightTheme` under
`HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Themes\Personalize`. It
affects newly drawn chrome, so set it **before** launching the app — anything
that reads the theme only at startup needs a restart.

The adapter falls back to `CopyFromScreen` at the window rect when
`PrintWindow` fails, which is only valid because it raises the window first.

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
| ios | macOS runners only. **`macos-latest` is Xcode 26, not 27** — the `xcode-27` label is a separate, arm64-only image. Pin the Xcode explicitly; the runner default moves without notice. Pre-install simulator runtimes or skip those matrix cells: an uninstalled runtime is a 5 GB download per job. Recording on CI is unverified — treat as best-effort. |
| macos / menubar | **no** — the permission cannot be granted non-interactively, the prompt blocks UI tests on macOS 15+, and headless/VNC capture renders windows as blank white or black |
| windows | Windows runners, with a desktop session |
| linux-desktop | only under Xvfb |

Where CI cannot capture, that is not a failure to hide. Mark the surface
`"skip": "<reason>"`, or record it in `evidenceGaps[]`. A named gap costs
nothing; a silent one costs the report its credibility.
