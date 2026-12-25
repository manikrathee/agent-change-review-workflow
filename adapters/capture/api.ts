#!/usr/bin/env -S npx tsx
/**
 * API / contract capture adapter.
 *
 * An HTTP surface has no pixels — the thing a human reviews is the contract.
 * Captures request + response for each declared endpoint, normalises the
 * volatile headers, and emits api-pair evidence.
 *
 *   npx tsx adapters/capture/api.ts --surface api --label before
 */
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const arg = (k: string, d?: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > -1 ? process.argv[i + 1]! : d;
};

const cfg = JSON.parse(readFileSync(resolve(arg('config', 'wrap.config.json')!), 'utf8'));
const label = arg('label', 'after')!;
const cycle = arg('cycle', 'current')!;
const outDir = join(cfg.evidence?.outDir ?? '.wrap', cycle, 'media');

const surface = (cfg.surfaces ?? []).find((s: any) => s.id === arg('surface'))
  ?? (cfg.surfaces ?? []).find((s: any) => s.kind === 'api');
if (!surface) { console.error('no api surface in config'); process.exit(1); }

const baseUrl = (arg('base', surface.target) ?? 'http://localhost:3000').replace(/\/$/, '');
type Endpoint = string | { method?: string; path: string; body?: unknown; headers?: Record<string, string> };
const endpoints: Endpoint[] = (surface.matrix?.endpoints ?? []) as Endpoint[];

if (!endpoints.length) { console.error('surface.matrix.endpoints is empty — nothing to capture'); process.exit(1); }

mkdirSync(outDir, { recursive: true });

/** Headers that differ on every request and would read as a change. */
const VOLATILE = new Set(['date', 'etag', 'x-request-id', 'request-id', 'set-cookie',
  'cf-ray', 'x-amz-request-id', 'x-runtime', 'age', 'last-modified', 'server-timing']);

function renderHeaders(h: Headers): string {
  return [...h.entries()]
    .filter(([k]) => !VOLATILE.has(k.toLowerCase()))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n');
}

const evidence: any[] = [];

for (const ep of endpoints) {
  const e = typeof ep === 'string' ? { path: ep } : ep;
  const method = (e.method ?? 'GET').toUpperCase();
  const url = `${baseUrl}${e.path}`;
  const slug = `${method}-${e.path}`.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50);

  let text = '';
  try {
    const res = await fetch(url, {
      method,
      headers: { accept: 'application/json', ...(e.headers ?? {}) },
      body: e.body ? JSON.stringify(e.body) : undefined,
    });
    const raw = await res.text();
    let pretty = raw;
    // Sort keys so an unordered serialiser does not read as a contract change.
    try { pretty = JSON.stringify(JSON.parse(raw), Object.keys(JSON.parse(raw)).sort(), 2); } catch { /* not json */ }
    text = [
      `${method} ${e.path}`,
      e.body ? `\n${JSON.stringify(e.body, null, 2)}\n` : '',
      `\n→ ${res.status} ${res.statusText}`,
      renderHeaders(res.headers),
      '',
      pretty,
    ].filter(Boolean).join('\n');
  } catch (err: any) {
    text = `${method} ${e.path}\n\n→ request failed: ${err.message}`;
  }

  const file = `${surface.id}-${label}-${slug}.txt`;
  writeFileSync(join(outDir, file), text);
  evidence.push({ surface: surface.id, type: 'api-pair', caption: `${method} ${e.path}`, [label]: text });
  console.error(`  ${label}  ${method} ${e.path}  →  media/${file}`);
}

writeFileSync(join(outDir, '..', `capture-${surface.id}-${label}.json`), JSON.stringify(evidence, null, 2));
console.log(JSON.stringify(evidence, null, 2));
