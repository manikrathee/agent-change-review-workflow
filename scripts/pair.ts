/**
 * Pairing: turn two capture runs into evidence.
 *
 * Adapters write capture-<surface>-before.json and -after.json. Something has
 * to zip them into single evidence entries — by hand is where mismatched pairs
 * come from, so it is done here, keyed on (surface, matrix, command), with the
 * image diff computed while both halves are in memory.
 */
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { join, extname } from 'node:path';
import { createRequire } from 'node:module';

const require_ = createRequire(import.meta.url);

export interface PairResult {
  evidence: any[];
  unmatched: { label: string; key: string }[];
}

/** Stable identity for a capture: same key before and after = one pair. */
const keyOf = (e: any) => [e.surface ?? '', e.matrix ?? '', e.command ?? '', e.caption ?? ''].join('|');

function diffImages(dir: string, beforeRel: string, afterRel: string, outRel: string) {
  let pixelmatch: any, PNG: any;
  try {
    pixelmatch = require_('pixelmatch');
    pixelmatch = pixelmatch.default ?? pixelmatch;
    ({ PNG } = require_('pngjs'));
  } catch { return null; }

  const a = PNG.sync.read(readFileSync(join(dir, beforeRel)));
  const b = PNG.sync.read(readFileSync(join(dir, afterRel)));

  // A layout change alters the height, and a raw diff would throw. Compare the
  // overlapping region and report the size change separately, rather than
  // refusing to diff exactly when something interesting happened.
  const width = Math.min(a.width, b.width);
  const height = Math.min(a.height, b.height);
  const resized = a.width !== b.width || a.height !== b.height;

  const crop = (src: any) => {
    if (src.width === width && src.height === height) return src;
    const out = new PNG({ width, height });
    PNG.bitblt(src, out, 0, 0, width, height, 0, 0);
    return out;
  };

  const out = new PNG({ width, height });
  const threshold = 0.1;
  const changed = pixelmatch(crop(a).data, crop(b).data, out.data, width, height,
    { threshold, includeAA: false, alpha: 0.2 });

  writeFileSync(join(dir, outRel), PNG.sync.write(out));
  return {
    src: outRel,
    changedPercent: Math.round((changed / (width * height)) * 10000) / 100,
    threshold,
    // A pure size change reads as "0% changed" on the overlap, which is
    // technically true and completely misleading. Flag it separately.
    ...(resized ? {
      sizeChanged: { before: `${a.width}x${a.height}`, after: `${b.width}x${b.height}` },
      note: `dimensions changed ${a.width}x${a.height} → ${b.width}x${b.height}; the percentage covers only the overlapping ${width}x${height}`,
    } : {}),
  };
}

export function pair(cycleDir: string): PairResult {
  const mediaDir = join(cycleDir, 'media');
  const files = existsSync(cycleDir) ? readdirSync(cycleDir).filter(f => /^capture-.*-(before|after)\.json$/.test(f)) : [];

  const halves: Record<'before' | 'after', Map<string, any>> = { before: new Map(), after: new Map() };
  for (const f of files) {
    const label = /-before\.json$/.test(f) ? 'before' : 'after';
    for (const e of JSON.parse(readFileSync(join(cycleDir, f), 'utf8'))) halves[label].set(keyOf(e), e);
  }

  const evidence: any[] = [];
  const unmatched: { label: string; key: string }[] = [];

  for (const [key, b] of halves.before) {
    const a = halves.after.get(key);
    if (!a) { unmatched.push({ label: 'before', key }); continue; }

    const merged: any = { ...b, ...a };
    merged.before = b.before ?? b.src;
    merged.after = a.after ?? a.src;
    delete merged.beforeFile; delete merged.afterFile; delete merged.src;

    if (!merged.type) merged.type = 'screenshot-pair';

    // Compute a diff when both halves are images that exist on disk.
    if (typeof merged.before === 'string' && typeof merged.after === 'string'
        && extname(merged.before) === '.png' && extname(merged.after) === '.png'
        && existsSync(join(cycleDir, merged.before)) && existsSync(join(cycleDir, merged.after))) {
      const outRel = merged.before.replace(/-before-/, '-diff-');
      const d = diffImages(cycleDir, merged.before, merged.after, outRel);
      if (d) {
        merged.diff = d;
        merged.type = 'image-diff';
        // A pair that differs in nothing is worth saying out loud: it means the
        // change did not reach this condition, which is itself a finding.
        if (d.changedPercent === 0) merged.caption = (merged.caption ?? merged.matrix ?? '') + ' — identical';
      }
    }
    evidence.push(merged);
  }
  for (const [key] of halves.after) if (!halves.before.has(key)) unmatched.push({ label: 'after', key });

  return { evidence, unmatched };
}
