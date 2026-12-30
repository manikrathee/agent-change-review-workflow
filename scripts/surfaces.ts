/**
 * The surface model.
 *
 * A "surface" is something a project ships that a human can perceive: a web
 * page, a CLI, an iOS screen, a menu bar item, an HTTP endpoint. Everything
 * platform-specific in wrap lives here — what evidence a change to that surface
 * owes, how to vary it, and which tools can capture it.
 *
 * wrap v2 hardcoded viewports and themes, which only describe a browser. A CLI
 * has no viewport; a menu bar popover has no theme toggle you can reach from a
 * page. v3 replaces both with declared surfaces.
 */

export type SurfaceKind =
  | 'web' | 'cli' | 'tui'
  | 'ios' | 'android'
  | 'macos' | 'windows' | 'linux-desktop' | 'menubar'
  | 'api' | 'library';

export interface Surface {
  id: string;
  kind: SurfaceKind;
  label?: string;
  /** web: URL to capture. cli: the binary. ios/android: scheme or package. */
  target?: string;
  /** Commands to capture for a cli/tui surface, each a separate evidence pair. */
  commands?: string[];
  /** macOS/menubar: bundle id, used to find the window to capture. */
  bundleId?: string;
  /** What to vary. Shape depends on kind; see KINDS[kind].matrixKeys. */
  matrix?: Record<string, unknown>;
  /** Selectors (web) or screen regions (native) to blank out before capture. */
  mask?: string[];
  /** Set when a surface genuinely cannot be captured in this environment. */
  skip?: string;
}

export interface EvidenceRule {
  /** Evidence types that satisfy this surface, in order of preference. */
  accepts: string[];
  /** Human-readable statement of the minimum, used in verify output. */
  requires: string;
  /** True when a captioned recording is also expected, not just stills. */
  wantsRecording?: boolean;
}

export interface ToolProbe {
  /** Shell command that exits 0 when the tool is usable. */
  check: string;
  /** What it is needed for. */
  purpose: string;
  /** How to install it. */
  install?: string;
  /** Platforms where this probe is even meaningful. */
  onlyOn?: NodeJS.Platform[];
}

export interface KindSpec {
  label: string;
  matrixKeys: string[];
  evidence: EvidenceRule;
  tools: ToolProbe[];
  /** Capture adapter, relative to the skill root. */
  adapter?: string;
  notes?: string;
}

/**
 * The registry. Adding a platform means adding an entry here plus its adapter —
 * nothing in the CLI, the schema or the renderer needs to change.
 */
export const KINDS: Record<SurfaceKind, KindSpec> = {
  web: {
    label: 'Web page',
    matrixKeys: ['viewports', 'themes', 'locales'],
    evidence: {
      accepts: ['screenshot-pair', 'image-diff', 'recording'],
      requires: 'a before/after screenshot pair at every configured viewport x theme, or a captioned recording for an interaction change',
    },
    tools: [{
      // Resolving the package is not enough — the browser binary is a separate
      // download, and its absence only surfaces at capture time.
      check: 'node -e "const{chromium}=require(\'playwright\');if(!require(\'fs\').existsSync(chromium.executablePath()))process.exit(1)"',
      purpose: 'headless screenshots and recordings (package + browser binary)',
      install: 'npm i -D playwright && npx playwright install chromium',
    }],
    adapter: 'adapters/capture/web.ts',
  },

  cli: {
    label: 'Command-line tool',
    matrixKeys: ['width', 'height', 'theme', 'color'],
    evidence: {
      accepts: ['terminal-pair', 'code-diff'],
      requires: 'a before/after capture of real stdout for each declared command',
    },
    tools: [
      { check: 'command -v vhs', purpose: 'rendered terminal gifs for interactive or progressive output', install: 'brew install vhs  # or: go install github.com/charmbracelet/vhs@latest' },
      { check: 'command -v script', purpose: 'capturing stdout with ANSI colour intact' },
    ],
    adapter: 'adapters/capture/cli.ts',
    notes: 'Text is the primary evidence. A recording is only owed when the change is interactive or animated.',
  },

  tui: {
    label: 'Terminal UI',
    matrixKeys: ['width', 'height', 'theme'],
    evidence: {
      accepts: ['recording', 'terminal-pair'],
      requires: 'a captioned recording — a TUI is a layout, and a single frame misses the interaction',
      wantsRecording: true,
    },
    tools: [{ check: 'command -v vhs', purpose: 'scripted terminal recording', install: 'brew install vhs' }],
    adapter: 'adapters/capture/cli.ts',
  },

  ios: {
    label: 'iOS / iPadOS app',
    matrixKeys: ['devices', 'os', 'appearances', 'textSizes'],
    evidence: {
      accepts: ['screenshot-pair', 'image-diff', 'recording'],
      requires: 'a before/after screenshot pair per device x appearance, or a captioned recording for a flow change',
    },
    tools: [
      { check: 'xcrun simctl help', purpose: 'simulator screenshots, recordings and status-bar overrides', install: 'Install Xcode', onlyOn: ['darwin'] },
    ],
    adapter: 'adapters/capture/ios.sh',
    notes: 'macOS with Xcode only; nothing here works from Linux CI. Apple publishes no simctl reference docs, so flags can change between Xcode versions — run `adapters/capture/ios.sh --probe` if a capture misbehaves. The textSizes axis may be unavailable: simctl content_size values are undocumented and the adapter degrades to default rather than failing.',
  },

  android: {
    label: 'Android app',
    matrixKeys: ['devices', 'api', 'appearances', 'fontScales'],
    evidence: {
      accepts: ['screenshot-pair', 'image-diff', 'recording'],
      requires: 'a before/after screenshot pair per device x appearance, or a captioned recording for a flow change',
    },
    tools: [{ check: 'command -v adb', purpose: 'device/emulator screenshots and recordings', install: 'Install Android platform-tools' }],
    adapter: 'adapters/capture/android.sh',
  },

  macos: {
    label: 'macOS app',
    matrixKeys: ['appearances', 'windowSizes'],
    evidence: {
      accepts: ['screenshot-pair', 'image-diff', 'recording'],
      requires: 'a before/after capture of the affected window',
    },
    tools: [
      { check: 'command -v screencapture', purpose: 'window and region capture', onlyOn: ['darwin'] },
      { check: 'command -v osascript', purpose: 'placing and sizing the window so a pair is comparable', onlyOn: ['darwin'] },
    ],
    adapter: 'adapters/capture/macos.sh',
    notes: 'Needs a logged-in GUI session and Screen Recording permission, neither of which exists on a CI runner. Without permission screencapture still exits 0 and writes a picture of the desktop wallpaper with every window missing, so the adapter preflights CGPreflightScreenCaptureAccess and refuses rather than capturing.',
  },

  menubar: {
    label: 'Menu bar / status item',
    matrixKeys: ['appearances', 'states'],
    evidence: {
      accepts: ['screenshot-pair', 'image-diff', 'recording'],
      requires: 'a before/after capture of the status item AND of its open panel — the icon alone hides most of the change',
    },
    tools: [
      { check: 'command -v screencapture', purpose: 'region capture of the menu bar strip', onlyOn: ['darwin'] },
    ],
    adapter: 'adapters/capture/macos.sh',
    notes: 'The hardest surface to capture. On macOS 26 the status-item and menu windows are not listed under the owning app process, so finding them by process fails; and an anchored panel is a separate window from the one you would target, so a window capture silently omits it. Region capture of a computed rect is the reliable path. Two shots are owed: the status item and its open panel.',
  },

  windows: {
    label: 'Windows app',
    matrixKeys: ['appearances', 'windowSizes', 'dpi'],
    evidence: {
      accepts: ['screenshot-pair', 'image-diff', 'recording'],
      requires: 'a before/after capture of the affected window',
    },
    tools: [{ check: 'powershell -Command "Get-Command Add-Type"', purpose: 'window capture via .NET', onlyOn: ['win32'] }],
    adapter: 'adapters/capture/windows.ps1',
  },

  'linux-desktop': {
    label: 'Linux desktop app',
    matrixKeys: ['appearances', 'windowSizes'],
    evidence: {
      accepts: ['screenshot-pair', 'image-diff', 'recording'],
      requires: 'a before/after capture of the affected window',
    },
    tools: [
      // The binary existing is not enough: a headless container has ImageMagick
      // and no display, which would report a capture path that silently fails.
      { check: '[ -n "$WAYLAND_DISPLAY" ] || [ -n "$DISPLAY" ]', purpose: 'a display to capture from (DISPLAY or WAYLAND_DISPLAY)', install: 'Run under a desktop session, or start Xvfb for CI', onlyOn: ['linux'] },
      { check: 'command -v grim || command -v scrot || command -v import', purpose: 'window capture (Wayland: grim; X11: scrot or ImageMagick import)', install: 'apt install grim  # or scrot / imagemagick', onlyOn: ['linux'] },
    ],
    adapter: 'adapters/capture/linux.sh',
  },

  api: {
    label: 'HTTP API / contract',
    matrixKeys: ['endpoints'],
    evidence: {
      accepts: ['api-pair', 'code-diff'],
      requires: 'a before/after request+response pair for each changed endpoint',
    },
    tools: [{ check: 'command -v curl', purpose: 'capturing request/response pairs' }],
    adapter: 'adapters/capture/api.ts',
    notes: 'No pixels. The contract is the thing a human reviews.',
  },

  library: {
    label: 'Library / no user-facing surface',
    matrixKeys: [],
    evidence: {
      accepts: ['code-diff', 'metric', 'diagram'],
      requires: 'the diff plus test output; a diagram only if the shape of the thing changed',
    },
    tools: [],
    notes: 'Deliberately expects no visual evidence. Declaring a library surface is how a project opts out of screenshots honestly, rather than having wrap nag for them.',
  },
};

/** Default matrices, applied when a surface declares a kind but no matrix. */
export const DEFAULT_MATRIX: Record<SurfaceKind, Record<string, unknown>> = {
  web: { viewports: [[1440, 900], [390, 844]], themes: ['light'] },
  cli: { width: 100, height: 30, color: true },
  tui: { width: 100, height: 30 },
  ios: { devices: ['iPhone 17 Pro'], appearances: ['light', 'dark'] },
  android: { devices: ['pixel_8'], appearances: ['light', 'dark'] },
  macos: { appearances: ['light', 'dark'] },
  menubar: { appearances: ['light', 'dark'], states: ['idle', 'open'] },
  windows: { appearances: ['light'] },
  'linux-desktop': { appearances: ['light'] },
  api: { endpoints: [] },
  library: {},
};

/**
 * v2 configs described a browser and nothing else. Rather than break every
 * existing config, synthesise the equivalent web surface.
 */
export function migrateLegacy(cfg: any): Surface[] {
  const ev = cfg?.evidence ?? {};
  if (!ev.viewports && !ev.themes) return [];
  return [{
    id: 'web',
    kind: 'web',
    label: 'Web (migrated from wrap v2 config)',
    matrix: { viewports: ev.viewports ?? DEFAULT_MATRIX.web.viewports, themes: ev.themes ?? ['light'] },
    mask: ev.mask ?? [],
  }];
}

export function resolveSurfaces(cfg: any): Surface[] {
  const declared: Surface[] = Array.isArray(cfg?.surfaces) ? cfg.surfaces : [];
  const surfaces = declared.length ? declared : migrateLegacy(cfg);
  return surfaces.map(s => ({
    ...s,
    matrix: { ...(DEFAULT_MATRIX[s.kind] ?? {}), ...(s.matrix ?? {}) },
  }));
}

/** Expand a surface's matrix into the individual capture conditions. */
export function expandMatrix(s: Surface): string[] {
  const m = (s.matrix ?? {}) as any;
  const axes: string[][] = [];
  if (Array.isArray(m.viewports)) axes.push(m.viewports.map((v: number[]) => `${v[0]}x${v[1]}`));
  if (Array.isArray(m.devices)) axes.push(m.devices);
  if (Array.isArray(m.os)) axes.push(m.os.map((o: string) => `iOS ${o}`));
  if (Array.isArray(m.api)) axes.push(m.api.map((a: string) => `API ${a}`));
  if (Array.isArray(m.themes)) axes.push(m.themes);
  if (Array.isArray(m.appearances)) axes.push(m.appearances);
  if (Array.isArray(m.textSizes)) axes.push(m.textSizes);
  if (Array.isArray(m.fontScales)) axes.push(m.fontScales.map(String));
  if (Array.isArray(m.states)) axes.push(m.states);
  if (typeof m.width === 'number') axes.push([`${m.width}x${m.height ?? 30}`]);
  if (!axes.length) return ['default'];
  return axes.reduce<string[]>(
    (acc, axis) => acc.flatMap(prefix => axis.map(v => prefix ? `${prefix} · ${v}` : v)),
    [''],
  );
}
