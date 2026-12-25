#!/usr/bin/env -S npx tsx
/**
 * CLI / TUI capture adapter.
 *
 * A command-line tool has no viewport, so its evidence is the literal output of
 * the same command before and after — with colour intact, because colour is
 * often part of what changed. Run once per label, in the same session:
 *
 *   npx tsx adapters/capture/cli.ts --surface cli --label before
 *
 * Writes media/<surface>-<label>-<slug>.ansi and prints evidence entries.
 */
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execSync } from 'node:child_process';

const arg = (k: string, d?: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > -1 ? process.argv[i + 1]! : d;
};

const cfg = JSON.parse(readFileSync(resolve(arg('config', 'wrap.config.json')!), 'utf8'));
const surfaceId = arg('surface');
const label = arg('label', 'after')!;
const cycle = arg('cycle', 'current')!;
const outDir = join(cfg.evidence?.outDir ?? '.wrap', cycle, 'media');

const surface = (cfg.surfaces ?? []).find((s: any) => s.id === surfaceId)
  ?? (cfg.surfaces ?? []).find((s: any) => ['cli', 'tui'].includes(s.kind));
if (!surface) { console.error('no cli/tui surface in config'); process.exit(1); }

const m = surface.matrix ?? {};
const width = m.width ?? 100;
const height = m.height ?? 30;
const base = surface.target ?? '';
const commands: string[] = surface.commands?.length ? surface.commands : [''];

mkdirSync(outDir, { recursive: true });

/** Does the environment have a real `script` for tty emulation? */
const hasScript = (() => {
  try { execSync('command -v script', { stdio: 'ignore' }); return true; } catch { return false; }
})();

/**
 * Non-deterministic output makes a before/after diff unreadable: every run
 * differs on timings and paths even when nothing changed. Normalise the usual
 * offenders, and let a project add its own patterns via matrix.normalise.
 */
const NORMALISERS: [RegExp, string][] = [
  [/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?Z?\b/g, '<timestamp>'],
  [/\b\d+(\.\d+)?\s?(ms|sec|seconds)\b/g, '<duration>'],
  [/\bpid[= ]\d+\b/gi, 'pid=<pid>'],
  [/\/(?:home|Users)\/[^\s:,)"']+/g, '<path>'],
];

/**
 * Versions and commit SHAs are only sometimes noise: a version bump inside a
 * cycle is a real change to help text, and blanking it would hide exactly what
 * a reviewer should see. Opt in per project instead of normalising by default.
 */
const OPTIONAL: Record<string, [RegExp, string]> = {
  versions: [/\bv?\d+\.\d+\.\d+(-[\w.]+)?\b/g, '<version>'],
  shas: [/\b[0-9a-f]{7,40}\b/g, '<sha>'],
};

/**
 * `script` gives a real pty, which is how colour survives — but the pty's line
 * discipline also emits cursor-positioning and erase-line sequences that are
 * not part of the program's output. Keep SGR (colour/weight); drop the rest,
 * or every captured line carries a meaningless \x1b[1G\x1b[0K prefix and the
 * before/after diff is unreadable.
 */
function stripControl(text: string): string {
  return text
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')      // OSC (window titles)
    .replace(/\x1b\[[0-9;?]*([@-~])/g, (seq, final) => (final === 'm' ? seq : ''))
    .replace(/\x1b[()][0-9A-B]/g, '')                        // charset selection
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '');          // stray control bytes

}

function normalise(text: string, viaScript = false): string {
  let out = stripControl(text);
  // `script` appends a lone backslash of its own after the program's output.
  // Only strip it when script was actually used, so a program whose real last
  // line ends in a backslash is not quietly altered.
  if (viaScript) out = out.replace(/\n?\\[ \t]*$/, '');
  for (const [re, to] of NORMALISERS) out = out.replace(re, to);
  for (const key of (m.normaliseAlso ?? []) as string[]) {
    const rule = OPTIONAL[key];
    if (rule) out = out.replace(rule[0], rule[1]);
  }
  for (const extra of (m.normalise ?? []) as string[]) {
    try { out = out.replace(new RegExp(extra, 'g'), '<redacted>'); } catch { /* bad pattern: skip */ }
  }
  // Trailing whitespace differs for no reason and shows as a change.
  return out.split('\n').map(l => l.replace(/\s+$/, '')).join('\n').trim();
}

const evidence: any[] = [];

for (const cmd of commands) {
  const full = [base, cmd].filter(Boolean).join(' ');
  const slug = (cmd || 'default').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'default';

  // Force colour on: a pipe is not a tty, so most tools disable it, and then
  // the captured "before" has no colour to compare against.
  const env = {
    ...process.env,
    FORCE_COLOR: '1', CLICOLOR_FORCE: '1', TERM: 'xterm-256color',
    COLUMNS: String(width), LINES: String(height),
    NO_COLOR: undefined as unknown as string,
  };

  let raw = '';
  let exit = 0;
  try {
    // `script` gives a real pty, which is the only way some tools emit colour.
    raw = hasScript
      ? execSync(`script -qec ${JSON.stringify(full)} /dev/null`, { env, encoding: 'utf8', maxBuffer: 8 << 20 })
      : execSync(full, { env, encoding: 'utf8', maxBuffer: 8 << 20, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e: any) {
    // A non-zero exit is often the point (error formatting is UI too).
    raw = `${e.stdout ?? ''}${e.stderr ?? ''}`;
    exit = e.status ?? 1;
  }

  const text = normalise(raw.replace(/\r\n/g, '\n'), hasScript);
  const file = `${surface.id}-${label}-${slug}.ansi`;
  writeFileSync(join(outDir, file), text);

  evidence.push({
    surface: surface.id,
    type: 'terminal-pair',
    command: full,
    matrix: `${width}x${height}`,
    ansi: /\x1b\[/.test(text),
    exitCode: exit,
    [label]: text,
    [`${label}File`]: `media/${file}`,
  });
  console.error(`  ${label}  ${full}  →  media/${file} (${text.length}b, exit ${exit})`);
}

writeFileSync(join(outDir, '..', `capture-${surface.id}-${label}.json`), JSON.stringify(evidence, null, 2));
console.log(JSON.stringify(evidence, null, 2));
