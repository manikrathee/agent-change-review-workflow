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

const HERE = dirname(fileURLToPath(import.meta.url));
const SKILL_ROOT = resolve(HERE, '..');
const VERSION = '2.0.0';

type Strictness = 'lenient' | 'standard' | 'strict';
interface Config {
  evidence: { viewports: [number, number][]; themes: string[]; baseRef: string;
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

function verify(dir: string, cfg: Config): Issue[] {
  const h = JSON.parse(readFileSync(join(dir, 'handoff.json'), 'utf8'));
  const out: Issue[] = [];
  const strict = cfg.strictness === 'strict';
  const err = (path: string, msg: string) => out.push({ level: 'error', path, msg });
  const warn = (path: string, msg: string) =>
    out.push({ level: strict ? 'error' : 'warn', path, msg });

  if (h.wrapVersion !== VERSION) err('wrapVersion', `expected ${VERSION}, got ${h.wrapVersion}`);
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

  // evidence minimums
  const ev = h.evidence ?? [];
  const kinds = new Set(decs.map((d: any) => d.kind));
  const has = (t: string) => ev.some((e: any) => e.type === t);
  if (kinds.has('design') && !has('screenshot-pair'))
    warn('evidence', 'a design decision with no before/after screenshot pair');
  if (ev.some((e: any) => e.type === 'recording' && cfg.evidence.recording.captions && !(e.captions?.length)))
    warn('evidence', 'a recording without captions is unreadable — annotate what to watch for');

  ev.forEach((e: any, i: number) => {
    if (!e.why) warn(`evidence[${i}].why`, 'evidence without reasoning beside it is just a picture');
    for (const f of ['before', 'after', 'src'] as const) {
      const v = e[f];
      if (v && e.type !== 'diagram' && e.type !== 'api-pair' && e.type !== 'code-diff'
          && !/^(https?:|data:)/.test(v) && !existsSync(join(dir, v)))
        err(`evidence[${i}].${f}`, `missing file: ${v}`);
    }
  });

  return out;
}

/* ---------------------------------------------------------------- render */

function inlineMedia(h: any, dir: string): any {
  const walk = (o: any): any => {
    if (Array.isArray(o)) return o.map(walk);
    if (o && typeof o === 'object') {
      const n: any = {};
      for (const [k, v] of Object.entries(o)) {
        if (['before', 'after', 'src'].includes(k) && typeof v === 'string'
            && !/^(https?:|data:)/.test(v) && existsSync(join(dir, v))) {
          const ext = extname(v).toLowerCase();
          if (MIME[ext]) {
            n[k] = `data:${MIME[ext]};base64,${readFileSync(join(dir, v)).toString('base64')}`;
            continue;
          }
        }
        n[k] = walk(v);
      }
      return n;
    }
    return o;
  };
  return walk(h);
}

function render(dir: string): string {
  const h = JSON.parse(readFileSync(join(dir, 'handoff.json'), 'utf8'));
  const tpl = readFileSync(join(SKILL_ROOT, 'templates/report.template.html'), 'utf8');
  const data = inlineMedia(h, dir);
  const html = tpl
    .replace('__TITLE__', `${h.cycle.title} · wrap`)
    .replace('__HANDOFF__', JSON.stringify(data).replace(/</g, '\\u003c'));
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
const needsCycle = new Set(['verify', 'render', 'review', 'resume']);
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
  default:
    console.log(`wrap v${VERSION}
  init [id]        scaffold a cycle
  verify [dir]     schema + evidence minimums (exit 1 on error)
  render [dir]     → report.html, self-contained
  review [dir]     serve it, wait for verdicts → review.json
  resume [dir]     print verdicts as an agent instruction block
  sync [--check]   propagate to CLAUDE.md / AGENTS.md / .cursorrules`);
}
