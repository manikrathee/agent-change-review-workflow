#!/usr/bin/env -S npx tsx
/**
 * wrap — end-of-cycle handoff tooling.
 *
 * init    scaffold .wrap/<id>/handoff.json + wrap.config.json
 * verify  validate handoff.json against the schema + evidence minimums
 * render  → report.html, self-contained (media inlined as data URIs)
 * review  serve the report, capture verdicts, write review.json
 * resume  print the human's verdicts as an instruction block for the agent
 * sync    rewrite the managed block in CLAUDE.md / AGENTS.md / .cursorrules
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, dirname, extname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';
import { KINDS, DEFAULT_MATRIX, resolveSurfaces, expandMatrix, type Surface, type SurfaceKind } from './surfaces.ts';
import { pair } from './pair.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const SKILL_ROOT = resolve(HERE, '..');
const VERSION = '3.0.0';
/** Handoffs from this version are still read, with a deprecation warning. */
const COMPAT = new Set(['2.0.0']);

type Strictness = 'lenient' | 'standard' | 'strict';
interface Config {
  /** Declared surfaces. Absent means a v2 config, migrated to a single web surface. */
  surfaces?: Surface[];
  evidence: { viewports?: [number, number][]; themes?: string[]; baseRef: string;
    recording: { format: string; maxSeconds: number; captions: boolean }; mask: string[]; outDir: string };
  rationale: { minDecisions: number; requireAlternatives: boolean; requireSelfCritique: boolean;
    selfAnswerFirst: boolean; maxOpenQuestions: number };
  review: { mode: 'server' | 'static'; port: number; requireVerdictOnEach: boolean; allowBulkApprove: boolean };
  sections: string[];
  strictness: Strictness;
  sync: { targets: string[] };
}

const MIME: Record<string, string> = { '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg',
  '.gif':'image/gif', '.webp':'image/webp', '.svg':'image/svg+xml', '.mp4':'video/mp4', '.webm':'video/webm' };

function loadConfig(cwd = process.cwd()): Config {
  const defaults = JSON.parse(readFileSync(join(SKILL_ROOT, 'templates/wrap.config.default.json'), 'utf8'));
  const userPath = join(process.env.HOME ?? '', '.config/wrap/config.json');
  const user = existsSync(userPath) ? JSON.parse(readFileSync(userPath, 'utf8')) : {};
  const projPath = join(cwd, 'wrap.config.json');
  const proj = existsSync(projPath) ? JSON.parse(readFileSync(projPath, 'utf8')) : {};
  return deepMerge(deepMerge(defaults, user), proj) as Config;
}

function deepMerge<T>(a: T, b: any): T {
  if (b === undefined) return a;
  if (Array.isArray(b) || typeof b !== 'object' || b === null) return b as T;
  const out: any = { ...(a as any) };
  for (const k of Object.keys(b)) out[k] = deepMerge((a as any)?.[k], b[k]);
  return out;
}

/* ---------------------------------------------------------------- verify */

interface Issue { level: 'error' | 'warn'; path: string; msg: string }

/** Evidence types whose before/after/src are paths on disk rather than inline content. */
const PATH_TYPES = new Set(['screenshot-pair', 'screenshot', 'recording', 'image-diff']);

function verify(dir: string, cfg: Config): Issue[] {
  const h = JSON.parse(readFileSync(join(dir, 'handoff.json'), 'utf8'));
  const out: Issue[] = [];
  const strict = cfg.strictness === 'strict';
  const err = (path: string, msg: string) => out.push({ level: 'error', path, msg });
  const warn = (path: string, msg: string) =>
    out.push({ level: strict ? 'error' : 'warn', path, msg });

  if (h.wrapVersion !== VERSION) {
    if (COMPAT.has(h.wrapVersion))
      warn('wrapVersion', `${h.wrapVersion} is readable but deprecated — v${VERSION} adds surfaces; re-emit when convenient`);
    else err('wrapVersion', `expected ${VERSION}, got ${h.wrapVersion}`);
  }
  for (const k of ['id', 'title', 'agent', 'baseRef', 'headRef'])
    if (!h.cycle?.[k]) err(`cycle.${k}`, 'required');
  if (!h.summary?.narrative) err('summary.narrative', 'required');

  const decs = h.decisions ?? [];
  if (decs.length < cfg.rationale.minDecisions)
    err('decisions', `need at least ${cfg.rationale.minDecisions}, got ${decs.length}`);

  decs.forEach((d: any, i: number) => {
    const p = `decisions[${i}]`;
    if (!d.because) err(`${p}.because`, 'the "why" is the point of the report');
    if (!['high', 'medium', 'low'].includes(d.confidence))
      err(`${p}.confidence`, 'must be high | medium | low — never omitted');
    if (cfg.rationale.requireAlternatives && !(d.alternatives?.length))
      warn(`${p}.alternatives`, 'a decision with no alternative was not a decision — cut it or name what it beat');
    if (cfg.rationale.requireSelfCritique && !d.selfCritique)
      warn(`${p}.selfCritique`, 'write the strongest case against what you shipped');
  });

  if (decs.length && decs.every((d: any) => d.confidence === 'high'))
    warn('decisions', 'every decision is high confidence — calibration is probably broken');

  // grill-me rule 3: never ask what you could find yourself
  (h.openQuestions ?? []).forEach((q: any, i: number) => {
    const p = `openQuestions[${i}]`;
    if (!q.recommendation) err(`${p}.recommendation`, 'never present a naked question');
    if (cfg.rationale.selfAnswerFirst && !q.selfAnswered?.attempted)
      err(`${p}.selfAnswered`, 'resolve it from the codebase first, or record why you could not');
  });
  if ((h.openQuestions ?? []).length > cfg.rationale.maxOpenQuestions)
    warn('openQuestions', `${h.openQuestions.length} questions exceeds max ${cfg.rationale.maxOpenQuestions} — most should have been self-answered`);

  // evidence minimums, driven by the surfaces this change touched
  const ev = h.evidence ?? [];
  // A handoff records the surfaces ITS cycle touched, which is what makes it
  // readable on its own. Those win over the local config — otherwise verifying
  // a handoff from another project fails against this project's surfaces.
  // The config still supplies the capture matrix where the ids line up.
  const configSurfaces = new Map(resolveSurfaces(cfg).map(s => [s.id, s]));
  const surfaces: Surface[] = Array.isArray(h.surfaces) && h.surfaces.length
    ? h.surfaces.map((s: any) => ({
        ...s,
        matrix: s.matrix ?? configSurfaces.get(s.id)?.matrix ?? DEFAULT_MATRIX[s.kind as SurfaceKind] ?? {},
      }))
    : [...configSurfaces.values()];
  const byId = new Map(surfaces.map(s => [s.id, s]));

  // An evidence item or decision may name a surface; an unknown id is a typo
  // that would otherwise silently skip every check below.
  for (const [i, e] of ev.entries())
    if (e.surface && !byId.has(e.surface))
      err(`evidence[${i}].surface`, `"${e.surface}" is not a declared surface (${[...byId.keys()].join(', ') || 'none declared'})`);

  const touched = new Set<string>(
    [...decs, ...ev].map((x: any) => x.surface).filter((x: any): x is string => typeof x === 'string'));

  for (const id of touched) {
    const surface = byId.get(id);
    if (!surface) continue;
    const spec = KINDS[surface.kind];
    if (!spec) { err('surfaces', `unknown surface kind "${surface.kind}"`); continue; }
    if (surface.skip) continue;

    const mine = ev.filter((e: any) => e.surface === id);
    if (!mine.some((e: any) => spec.evidence.accepts.includes(e.type)))
      warn(`evidence[${id}]`, `${spec.label}: ${spec.evidence.requires}`);

    if (spec.evidence.wantsRecording && !mine.some((e: any) => e.type === 'recording'))
      warn(`evidence[${id}]`, `${spec.label}: ${spec.evidence.requires}`);

    // A pair per capture condition. Falling short is normal and fine — it just
    // has to be stated, so the human knows the matrix was not fully covered.
    const conditions = expandMatrix(surface);
    const covered = new Set(mine.map((e: any) => e.matrix).filter(Boolean));
    const missing = conditions.filter(c => !covered.has(c));
    if (conditions.length > 1 && missing.length && !(h.evidenceGaps ?? []).length)
      warn(`evidence[${id}]`, `no evidence for ${missing.length}/${conditions.length} capture conditions (${missing.slice(0, 3).join('; ')}${missing.length > 3 ? '; …' : ''}) and no evidenceGaps entry explaining why`);
  }

  if (ev.some((e: any) => e.type === 'recording' && cfg.evidence.recording.captions && !(e.captions?.length)))
    warn('evidence', 'a recording without captions is unreadable — annotate what to watch for');
  for (const [i, e] of ev.entries())
    if (e.type === 'terminal-pair' && !e.before && !e.after)
      err(`evidence[${i}]`, 'a terminal-pair needs before and after text');

  ev.forEach((e: any, i: number) => {
    if (!e.why) warn(`evidence[${i}].why`, 'evidence without reasoning beside it is just a picture');
    // Allowlist, not a blocklist: these types carry file paths; every other
    // type carries inline content. A blocklist meant each newly added inline
    // type (terminal-pair was the first) got its text stat()ed as a filename.
    if (PATH_TYPES.has(e.type)) {
      for (const f of ['before', 'after', 'src'] as const) {
        const v = e[f];
        if (v && !/^(https?:|data:)/.test(v) && !existsSync(join(dir, v)))
          err(`evidence[${i}].${f}`, `missing file: ${v}`);
      }
    }
  });

  return out;
}

/* ---------------------------------------------------------------- render */

/**
 * Media budget. The page base64-inlines media so a report is one portable file,
 * but a multi-surface cycle can hold twenty screenshots. Past the budget,
 * files stay external and the report says so, rather than producing a document
 * too large to open or publish.
 */
const INLINE_BUDGET = 12 * 1024 * 1024;

function inlineMedia(h: any, dir: string): { data: any; external: string[] } {
  let used = 0;
  const external: string[] = [];
  const walk = (o: any): any => {
    if (Array.isArray(o)) return o.map(walk);
    if (o && typeof o === 'object') {
      const n: any = {};
      for (const [k, v] of Object.entries(o)) {
        if (['before', 'after', 'src'].includes(k) && typeof v === 'string'
            && !/^(https?:|data:)/.test(v) && existsSync(join(dir, v))) {
          const ext = extname(v).toLowerCase();
          if (MIME[ext]) {
            const buf = readFileSync(join(dir, v));
            // base64 is ~4/3 of the raw bytes.
            if (used + buf.length * 1.34 <= INLINE_BUDGET) {
              used += buf.length * 1.34;
              n[k] = `data:${MIME[ext]};base64,${buf.toString('base64')}`;
              continue;
            }
            external.push(v);
          }
        }
        n[k] = walk(v);
      }
      return n;
    }
    return o;
  };
  const data = walk(h);
  return { data, external };
}

/**
 * Pre-render mermaid to SVG so the report does not depend on a CDN at view
 * time. Without this the page silently shows no diagrams offline, behind a
 * strict network policy, or once the pinned CDN version goes away — and a
 * review report that quietly drops its architecture diagrams is worse than one
 * that never had them.
 */
function prerenderDiagrams(h: any, dir: string): { count: number; ok: boolean } {
  const diagrams = (h.evidence ?? []).filter((e: any) => e.type === 'diagram');
  if (!diagrams.length) return { count: 0, ok: true };
  try { execSync('mmdc --version', { stdio: 'ignore' }); }
  catch { return { count: diagrams.length, ok: false }; }

  const tmp = join(dir, '.mmd');
  mkdirSync(tmp, { recursive: true });
  let n = 0;
  for (const [i, e] of diagrams.entries()) {
    for (const half of ['before', 'after'] as const) {
      const src = e[half];
      if (typeof src !== 'string' || !src.trim()) continue;
      const inFile = join(tmp, `d${i}-${half}.mmd`);
      const outFile = join(tmp, `d${i}-${half}.svg`);
      try {
        writeFileSync(inFile, src);
        execSync(`mmdc -i ${JSON.stringify(inFile)} -o ${JSON.stringify(outFile)} -b transparent`,
          { stdio: 'ignore', timeout: 60_000 });
        e[`${half}Svg`] = readFileSync(outFile, 'utf8');
        n++;
      } catch { /* leave it to the client-side fallback */ }
    }
  }
  return { count: n, ok: true };
}

function render(dir: string): string {
  const h = JSON.parse(readFileSync(join(dir, 'handoff.json'), 'utf8'));
  const tpl = readFileSync(join(SKILL_ROOT, 'templates/report.template.html'), 'utf8');

  const dia = prerenderDiagrams(h, dir);
  if (!dia.ok)
    console.log(`  ! ${dia.count} diagram(s) left to the CDN fallback — install @mermaid-js/mermaid-cli for an offline-safe report`);

  const { data, external } = inlineMedia(h, dir);
  if (external.length)
    console.log(`  ! ${external.length} file(s) over the inline budget, left external — keep media/ beside report.html`);

  // Two-to-four plain sentences about the page, for search and link previews.
  const search = [
    `An end-of-cycle change review for ${h.cycle.title}.`,
    (h.summary?.narrative ?? '').split(/(?<=\.)\s/).slice(0, 2).join(' '),
    `It shows the reasoning behind each decision beside its evidence — screenshots, terminal output, before/after diagrams — with approve, reject or modify on every item.`,
    `Produced by the wrap skill; also called a handoff, change report or review report.`,
  ].join(' ').replace(/\s+/g, ' ').slice(0, 590);

  let html = tpl
    .replace('__SEARCH__', search.replace(/[<>"]/g, ''))
    .replace('__TITLE__', `${h.cycle.title} · wrap`)
    .replace('__HANDOFF__', JSON.stringify(data).replace(/</g, '\\u003c'));

  // Every diagram pre-rendered means the CDN script is dead weight and a
  // network request the viewer does not need. Drop it; keep it otherwise.
  const diagrams = (h.evidence ?? []).filter((e: any) => e.type === 'diagram');
  const allPrerendered = diagrams.length > 0
    && diagrams.every((e: any) => (!e.before || e.beforeSvg) && (!e.after || e.afterSvg));
  if (allPrerendered || diagrams.length === 0)
    html = html.replace(/\n?\s*<script src="https:\/\/cdnjs\.cloudflare\.com[^>]*><\/script>/, '');

  const out = join(dir, 'report.html');
  writeFileSync(out, html);
  return out;
}

/* ---------------------------------------------------------------- review */

function serve(dir: string, cfg: Config) {
  const file = render(dir);
  const html = readFileSync(file, 'utf8');
  const server = createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/review') {
      let body = '';
      req.on('data', c => (body += c));
      req.on('end', () => {
        writeFileSync(join(dir, 'review.json'), body);
        res.writeHead(200).end('{"ok":true}');
        console.log('\n  review.json written. Run:  wrap resume ' + dir + '\n');
        setTimeout(() => server.close(() => process.exit(0)), 400);
      });
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html);
  });
  server.listen(cfg.review.port, () => {
    console.log(`\n  Review ready → http://localhost:${cfg.review.port}\n  Waiting for verdicts…\n`);
  });
}

/* ---------------------------------------------------------------- resume */

function resume(dir: string) {
  const h = JSON.parse(readFileSync(join(dir, 'handoff.json'), 'utf8'));
  const rPath = join(dir, 'review.json');
  if (!existsSync(rPath)) {
    console.log('No review.json yet — the cycle is not complete. Run: wrap review ' + dir);
    process.exit(1);
  }
  const r = JSON.parse(readFileSync(rPath, 'utf8'));
  const label = (id: string) => {
    const [kind, key] = id.split(/:(.+)/);
    if (kind === 'dec') return h.decisions.find((d: any) => d.id === key)?.title ?? key;
    if (kind === 'q') return h.openQuestions.find((q: any) => q.id === key)?.question ?? key;
    return h.evidence?.find((e: any) => e.id === key)?.caption ?? key;
  };
  const by = (v: string) => Object.entries(r.verdicts).filter(([, x]: any) => x.verdict === v);
  const out: string[] = [
    `# Review outcome — ${h.cycle.title}`,
    `Reviewed ${new Date(r.reviewedAt).toLocaleString()}. Act in this order; do not start new work until these are closed.`, ''];
  const block = (title: string, v: string) => {
    const items = by(v);
    if (!items.length) return;
    out.push(`## ${title}`);
    items.forEach(([id, x]: any, i) =>
      out.push(`${i + 1}. **${label(id)}**${x.note ? `\n   → ${x.note}` : ''}`));
    out.push('');
  };
  block('REJECTED — redo these first', 'reject');
  block('MODIFY — change as directed', 'modify');
  const answered = by('approve').filter(([id]) => id.startsWith('q:'));
  if (answered.length) {
    out.push('## Decisions confirmed (recommendation accepted)');
    answered.forEach(([id]) => out.push(`- ${label(id)}`));
    out.push('');
  }
  out.push(`When these are done, run \`wrap\` again. The chain of reports is the decision log.`);
  console.log(out.join('\n'));
}

/* ---------------------------------------------------------------- doctor */

/**
 * Report which capture tooling is actually available for the surfaces this
 * project declares. Without this an agent discovers mid-cycle that simctl is
 * not on a Linux box, after the work is done and the evidence is owed.
 */
function doctor(cfg: Config): number {
  const surfaces = resolveSurfaces(cfg);
  if (!surfaces.length) {
    console.log('  No surfaces declared. Add a `surfaces` array to wrap.config.json —');
    console.log('  see the surface kinds in scripts/surfaces.ts. Without one, wrap cannot');
    console.log('  tell what evidence a change owes.');
    return 1;
  }

  console.log(`  platform: ${process.platform}  ·  surfaces: ${surfaces.length}\n`);
  let blocked = 0;

  for (const s of surfaces) {
    const spec = KINDS[s.kind];
    if (!spec) { console.log(`  ? ${s.id}: unknown kind "${s.kind}"`); blocked++; continue; }

    const conditions = expandMatrix(s);
    console.log(`  ${s.id}  (${spec.label})`);
    console.log(`     ${conditions.length} capture condition${conditions.length === 1 ? '' : 's'}: ${conditions.slice(0, 4).join('; ')}${conditions.length > 4 ? '; …' : ''}`);
    console.log(`     owes: ${spec.evidence.requires}`);

    if (s.skip) { console.log(`     SKIPPED: ${s.skip}`); console.log(''); continue; }

    for (const t of spec.tools) {
      if (t.onlyOn && !t.onlyOn.includes(process.platform)) {
        console.log(`     n/a  ${t.purpose} — needs ${t.onlyOn.join(' or ')}, this is ${process.platform}`);
        blocked++;
        continue;
      }
      let ok = false;
      try { execSync(t.check, { stdio: 'ignore' }); ok = true; } catch { ok = false; }
      if (ok) console.log(`     ok   ${t.purpose}`);
      else {
        console.log(`     MISS ${t.purpose}`);
        if (t.install) console.log(`          install: ${t.install}`);
        blocked++;
      }
    }
    if (spec.adapter) console.log(`     adapter: ${spec.adapter}`);
    if (spec.notes) console.log(`     note: ${spec.notes}`);
    console.log('');
  }

  if (blocked) {
    console.log(`  ${blocked} capture path${blocked === 1 ? '' : 's'} unavailable here.`);
    console.log('  That is not necessarily a failure: capture what you can, and record what');
    console.log('  you could not in evidenceGaps[] with the real reason. Marking a surface');
    console.log('  `skip` with a reason silences it for environments that genuinely cannot');
    console.log('  reach it (an iOS simulator from Linux CI, for example).');
  } else {
    console.log('  Every declared surface can be captured here.');
  }
  return 0;
}

/* ------------------------------------------------------------------ pair */

function pairCmd(dir: string) {
  const { evidence, unmatched } = pair(dir);
  if (!evidence.length && !unmatched.length) {
    console.log('  No capture-*-before.json / -after.json in ' + dir);
    console.log('  Run a capture adapter twice — once at the base commit, once at HEAD.');
    return;
  }
  for (const e of evidence) {
    const pct = e.diff
      ? (e.diff.sizeChanged
          ? `  resized ${e.diff.sizeChanged.before} → ${e.diff.sizeChanged.after}, ${e.diff.changedPercent}% of the overlap changed`
          : `  ${e.diff.changedPercent}% changed`)
      : '';
    // Show the command too: two captures of one CLI share a matrix, and
    // printing only the matrix made them look like duplicate lines.
    const what = [e.command, e.caption, e.matrix].filter(Boolean).join('  ');
    console.log(`  paired  ${e.surface ?? '?'}  ${what}${pct}`);
    if (e.diff?.note) console.log(`          ${e.diff.note}`);
  }
  // An unmatched half is a silently broken pair: the report would show one side
  // and the reviewer would not know the other was meant to exist.
  for (const u of unmatched)
    console.log(`  UNPAIRED  ${u.label} with no counterpart: ${u.key.replace(/\|+$/, '')}`);

  const hPath = join(dir, 'handoff.json');
  if (existsSync(hPath)) {
    const h = JSON.parse(readFileSync(hPath, 'utf8'));
    const existing = new Map((h.evidence ?? []).map((e: any) => [e.id, e]));
    for (const [i, e] of evidence.entries()) {
      const id = e.id ?? `${e.surface ?? 'ev'}-${i + 1}`;
      // Existing first so a human-written `why` or `caption` survives a
      // re-capture; the new capture then overwrites the mechanical fields
      // (paths, diff, matrix) that it alone is authoritative for.
      existing.set(id, { ...(existing.get(id) as any ?? {}), ...e, id });
    }
    h.evidence = [...existing.values()];
    writeFileSync(hPath, JSON.stringify(h, null, 2));
    console.log(`\n  Merged ${evidence.length} item(s) into handoff.json. Add a \`why\` to each — a`);
    console.log('  picture without the reasoning beside it is the thing wrap exists to prevent.');
  } else {
    writeFileSync(join(dir, 'paired-evidence.json'), JSON.stringify(evidence, null, 2));
    console.log(`\n  No handoff.json yet; wrote paired-evidence.json`);
  }
}

/* ------------------------------------------------------------------ sync */

const MANAGED = (v: string) => ({
  begin: `<!-- wrap:begin v${v} -->`, end: `<!-- wrap:end -->`,
});

/** Path to this skill's CLI, as written from the repo root that `sync` targets. */
function skillPath(file: string, cwd = process.cwd()): string {
  const rel = relative(cwd, join(SKILL_ROOT, file));
  // Outside the target repo (e.g. installed under ~/.claude/skills): keep it absolute.
  return !rel || rel.startsWith('..') ? join(SKILL_ROOT, file) : rel;
}

function managedBlock(): string {
  const cli = skillPath('scripts/wrap.ts');
  const schema = skillPath('templates/handoff.schema.json');
  return `${MANAGED(VERSION).begin}
<!-- Generated by \`wrap sync\`. Edits inside this block are overwritten. -->

## End-of-cycle handoff (wrap v${VERSION})

When a cycle of changes is implementation-complete, do not summarize it in chat.
Run the \`wrap\` skill:

1. Gather ground truth from \`git diff\`/\`git log\` against \`baseRef\` — never from memory.
2. Write \`.wrap/<cycle-id>/handoff.json\` per \`${schema}\`:
   decisions with alternatives, a self-critique, calibrated confidence, and
   evidence (before/after screenshots, captioned recordings, before/after mermaid).
3. Open questions follow grill-me rules: one at a time, each with a recommended
   answer, and never ask what you could resolve from the codebase yourself.
4. \`npx tsx ${cli} verify .wrap/<id> && … render && … review\`
5. Stop. One sentence about what is waiting. The report is the summary.
6. Next cycle starts with \`… resume .wrap/<id>\`.

The cycle is not complete until \`review.json\` exists.
${MANAGED(VERSION).end}`;
}

function sync(cfg: Config, check = false) {
  const block = managedBlock();
  let drift = false;
  for (const target of cfg.sync.targets) {
    const p = join(process.cwd(), target);
    const existing = existsSync(p) ? readFileSync(p, 'utf8') : '';
    const re = /<!-- wrap:begin v[\d.]+ -->[\s\S]*?<!-- wrap:end -->/;
    const next = re.test(existing)
      ? existing.replace(re, block)
      : (existing ? existing.trimEnd() + '\n\n' : '') + block + '\n';
    if (next === existing) { console.log(`  ok      ${target}`); continue; }
    drift = true;
    if (check) { console.log(`  DRIFT   ${target}`); continue; }
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, next);
    console.log(`  ${existing ? 'updated' : 'created'} ${target}`);
  }
  if (check && drift) { console.log(`\n  Run \`wrap sync\` to bring adapters to v${VERSION}.`); process.exit(1); }
}

/* ------------------------------------------------------------------ init */

function init(id: string, cfg: Config) {
  const dir = join(process.cwd(), cfg.evidence.outDir, id);
  mkdirSync(join(dir, 'media'), { recursive: true });
  const git = (c: string) => { try { return execSync(c, { encoding: 'utf8' }).trim(); } catch { return ''; } };
  const head = git('git rev-parse --abbrev-ref HEAD') || 'HEAD';
  const stat = git(`git diff --shortstat ${cfg.evidence.baseRef}...HEAD`);
  const m = /(\d+) files? changed(?:, (\d+) insertions?)?(?:.*?, (\d+) deletions?)?/.exec(stat);
  const skeleton = {
    wrapVersion: VERSION,
    cycle: { id, title: id.replace(/-/g, ' '), agent: process.env.WRAP_AGENT ?? 'unknown',
      baseRef: cfg.evidence.baseRef, headRef: head, startedAt: null, finishedAt: new Date().toISOString(), previewUrl: null },
    summary: { headline: '', narrative: '',
      stats: { filesChanged: m ? +m[1] : null, insertions: m?.[2] ? +m[2] : null, deletions: m?.[3] ? +m[3] : null,
        testsAdded: null, testsPassing: null, buildStatus: 'not-run' }, files: [] },
    surfaces: resolveSurfaces(cfg).map(s => ({ id: s.id, kind: s.kind, label: s.label ?? null })),
    decisions: [], reversals: [], evidence: [], evidenceGaps: [], risks: [], notDone: [],
    openQuestions: [], verification: [],
  };
  writeFileSync(join(dir, 'handoff.json'), JSON.stringify(skeleton, null, 2));
  if (!existsSync(join(process.cwd(), 'wrap.config.json')))
    writeFileSync(join(process.cwd(), 'wrap.config.json'),
      readFileSync(join(SKILL_ROOT, 'templates/wrap.config.default.json'), 'utf8'));
  console.log(`  ${dir}/handoff.json`);
}

/* ------------------------------------------------------------------- cli */

const [cmd, arg] = process.argv.slice(2);
const cfg = loadConfig();
const latest = () => {
  const base = join(process.cwd(), cfg.evidence.outDir);
  const dirs = existsSync(base) ? readdirSync(base, { withFileTypes: true }).filter(d => d.isDirectory()) : [];
  if (!dirs.length) { console.error('no cycles in ' + base); process.exit(1); }
  return join(base, dirs[dirs.length - 1].name);
};
// Resolved lazily: `sync` and `init` need no cycle directory, and `latest()`
// exits when none exist — eager resolution broke `sync` on a fresh repo.
const needsCycle = new Set(['verify', 'render', 'review', 'resume', 'pair']);
const dir = needsCycle.has(cmd ?? '')
  ? (arg && !arg.startsWith('--') ? resolve(arg) : latest())
  : '';

switch (cmd) {
  case 'init': init(arg ?? `cycle-${Date.now().toString(36)}`, cfg); break;
  case 'verify': {
    const issues = verify(dir, cfg);
    issues.forEach(i => console.log(`  ${i.level === 'error' ? '✗' : '!'} ${i.path}: ${i.msg}`));
    if (!issues.length) console.log('  ✓ handoff is complete');
    if (issues.some(i => i.level === 'error')) process.exit(1);
    break;
  }
  case 'render': console.log('  ' + render(dir)); break;
  case 'review': serve(dir, cfg); break;
  case 'resume': resume(dir); break;
  case 'sync': sync(cfg, process.argv.includes('--check')); break;
  case 'doctor': process.exit(doctor(cfg)); break;
  case 'pair': pairCmd(dir); break;
  default:
    console.log(`wrap v${VERSION}
  init [id]        scaffold a cycle
  doctor           which capture tooling is available for your surfaces
  verify [dir]     schema + surface evidence minimums (exit 1 on error)
  pair [dir]       zip before/after captures into evidence, with image diffs
  render [dir]     → report.html, self-contained
  review [dir]     serve it, wait for verdicts → review.json
  resume [dir]     print verdicts as an agent instruction block
  sync [--check]   propagate to CLAUDE.md / AGENTS.md / .cursorrules`);
}
