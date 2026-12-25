#!/usr/bin/env -S npx tsx
/**
 * Web capture adapter.
 *
 * Captures one label ("before" or "after") across a surface's full matrix.
 * Run it twice — once at the base commit, once at HEAD — in the SAME session,
 * so the pair is comparable. See reference/capture.md for the checkout dance.
 *
 *   npx tsx adapters/capture/web.ts --surface report --label before
 *
 * Writes .wrap/<cycle>/media/<surface>-<label>-<condition>.png and prints the
 * evidence entries as JSON, ready to paste into handoff.json.
 */
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';

// Resolve via CJS so this works whether playwright is a dependency of the
// project, hoisted elsewhere, or installed globally — an ESM `import` only
// finds the first of those, which made the adapter fail on machines where
// `wrap doctor` had just reported the tool as present.
const require_ = createRequire(import.meta.url);
let chromium: any;
try {
  ({ chromium } = require_('playwright'));
} catch {
  console.error('playwright is not resolvable here. Run: npm i -D playwright && npx playwright install chromium');
  process.exit(1);
}
type Page = any;

const arg = (k: string, d?: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > -1 ? process.argv[i + 1]! : d;
};

const cfgPath = resolve(arg('config', 'wrap.config.json')!);
if (!existsSync(cfgPath)) { console.error(`no config at ${cfgPath}`); process.exit(1); }
const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));

const surfaceId = arg('surface');
const label = arg('label', 'after')!;
const cycle = arg('cycle', 'current')!;
const outDir = join(cfg.evidence?.outDir ?? '.wrap', cycle, 'media');

const surface = (cfg.surfaces ?? []).find((s: any) => s.id === surfaceId)
  ?? (cfg.surfaces ?? []).find((s: any) => s.kind === 'web');
if (!surface) { console.error('no web surface in config'); process.exit(1); }

const m = surface.matrix ?? {};
const viewports: [number, number][] = m.viewports ?? [[1440, 900]];
const themes: string[] = m.themes ?? ['light'];
const url: string = arg('url', surface.target) ?? 'http://localhost:3000';

mkdirSync(outDir, { recursive: true });

/** Blank out anything non-deterministic, in BOTH halves of the pair. */
async function applyMasks(page: Page, selectors: string[]) {
  for (const sel of selectors) {
    try {
      await page.locator(sel).evaluateAll(els =>
        els.forEach(e => ((e as HTMLElement).style.visibility = 'hidden')));
    } catch { /* a selector matching nothing is fine; it may only exist in one half */ }
  }
}

const browser = await chromium.launch();
const evidence: any[] = [];

for (const [width, height] of viewports) {
  for (const theme of themes) {
    const page = await browser.newPage({
      viewport: { width, height },
      colorScheme: theme as 'light' | 'dark',
      // Pinned so a locale- or timezone-dependent string cannot differ between
      // the two halves and read as a change.
      locale: m.locale ?? 'en-US',
      timezoneId: m.timezone ?? 'UTC',
      deviceScaleFactor: m.scale ?? 1,
      reducedMotion: 'reduce',
    });
    await page.goto(url, { waitUntil: 'networkidle' });
    await page.emulateMedia({ colorScheme: theme as 'light' | 'dark' });
    await applyMasks(page, surface.mask ?? []);
    // Let web fonts settle; a shot taken mid-swap differs for no real reason.
    await page.evaluate(() => (document as any).fonts?.ready);

    const condition = `${width}x${height} · ${theme}`;
    const file = `${surface.id}-${label}-${width}x${height}-${theme}.png`;
    await page.screenshot({ path: join(outDir, file), fullPage: m.fullPage ?? false });
    await page.close();

    evidence.push({ surface: surface.id, matrix: condition, [label]: `media/${file}` });
    console.error(`  ${label}  ${condition}  →  media/${file}`);
  }
}

await browser.close();
writeFileSync(join(outDir, `..`, `capture-${surface.id}-${label}.json`), JSON.stringify(evidence, null, 2));
console.log(JSON.stringify(evidence, null, 2));
