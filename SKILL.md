---
name: wrap
description: Run at the end of a cycle of changes, before handing work back to the human. Produces a reviewable handoff — the why behind each decision adjacent to its evidence (screenshots, before/after diffs, screen recordings, architecture diagrams) — and a UI where the human approves, rejects, or modifies each item. Use when a task is implementation-complete, when the user says "wrap", "wrap it up", "hand it off", "ready for review", or at the end of any multi-file change. Do NOT use mid-implementation.
license: MIT
version: 2.0.0
---

# wrap

A cycle is not done when the code works. It is done when a human has **seen** what
changed, **understood why**, and **said yes**.

This skill turns the end of a cycle into a reviewable artifact. It is agent-agnostic:
Claude Code, Codex, and any other SKILL.md-reading agent all produce the same
`handoff.json`, and the same local renderer turns it into the same review UI.

## The contract

Everything an agent produces goes into one file:

```
.wrap/<cycle-id>/handoff.json     # conforms to templates/handoff.schema.json
.wrap/<cycle-id>/media/           # screenshots, recordings, diagram sources
.wrap/<cycle-id>/review.json      # written by the human, read by the next cycle
```

**The agent's only job is to produce a valid `handoff.json` plus its media.**
Rendering, review UI, and the write-back loop are handled by `scripts/wrap.ts`,
which no agent needs to modify. This split is what keeps the skill portable:
new agents only need to learn the schema, not the UI.

## Run order

Do these in order. Do not skip step 1 — a handoff written from memory at the
end of a long session is where the inaccuracies come from.

### 1. Gather ground truth (never ask the human for this)

```bash
git diff --stat <base>...HEAD
git log --oneline <base>...HEAD
git diff <base>...HEAD -- '*.test.*' '*.spec.*'   # did tests move with the code?
```

Read the actual diff of every file you are about to describe. Run the test
suite and the build. Record real numbers, not estimates. If a number is
unavailable, the field is `null` — never a guess.

### 2. Write the decisions (the "why")

This is the part that makes the report worth reading, and the part agents do
worst. A decision belongs in the report only if a competent engineer could
have reasonably chosen otherwise.

Apply the interrogation rules from `/grill-me` — but turned around. Grill-me
interrogates a plan *before* building; `wrap` interrogates the work *after*:

| grill-me rule | how wrap applies it |
|---|---|
| Ask one question at a time | `openQuestions` render one at a time. The human never faces a wall of decisions. |
| Every question ships a recommended answer | Every open question carries `recommendation` + the reasoning. Default action is "accept recommendation". |
| Never ask what you can find yourself | Before writing an open question, try to answer it from the codebase, git history, tests, or docs. Record the attempt in `selfAnswered`. A question you could have resolved is a bug in the report. |
| Exit on confirmed shared understanding | The cycle is not complete until `review.json` exists. No `review.json`, no done. |

Then add the inversion that grill-me does not cover — **grill your own
finished work**:

> For each decision, write the strongest case *against* what you shipped.
> If that case is stronger than your reasoning, you have not finished the
> cycle — go fix it, then wrap.

This is not performative. It catches real reversals: a plan that leads with
Lambda@Edge for static-site basic auth, interrogated honestly, becomes a
CloudFront Function — cheaper, faster to propagate, right-sized for the job.
Surface that reversal in `reversals[]` rather than hiding it. A report that
shows its own corrections is more trustworthy than one that doesn't.

**Confidence is required and must be honest.** `high` means you verified it.
`low` means you want the human to look hard. An all-`high` report is a report
nobody will read carefully next time.

### 3. Capture evidence

Every claim that can be shown should be shown, adjacent to its reasoning.
See `reference/capture.md` for the per-agent tool matrix — it covers Claude
Code (Chrome MCP / built-in browser / Playwright), Codex (Playwright or
`--screenshot` hooks), and the headless fallback.

Minimums by change type, enforced by `wrap verify`:

| change type | required evidence |
|---|---|
| visual / UI | before + after screenshot at each configured viewport |
| interaction / flow | recording, 3–20s, annotated with step captions |
| architecture / data flow | mermaid diagram, before + after |
| API / contract | request/response pair, before + after |
| internal refactor | diagram only if the shape changed; otherwise none |

Rules that make evidence trustworthy:
- Before-shots come from the **base commit**, captured in the same run as the
  after-shots. Never reuse a stale screenshot from earlier in the session.
- Identical viewport, seed data, theme, and locale across the pair. A diff
  caused by different fixture data is worse than no diff.
- Mask timestamps, avatars, and anything non-deterministic (`capture.mask`).
- Recordings get a caption track. A silent 12-second video of clicking around
  tells the human nothing about what to watch for.

### 4. Render and hand off

```bash
npx tsx scripts/wrap.ts verify .wrap/<cycle-id>   # schema + evidence minimums
npx tsx scripts/wrap.ts render .wrap/<cycle-id>   # → report.html, self-contained
npx tsx scripts/wrap.ts review .wrap/<cycle-id>   # serves it, waits for decisions
```

Then stop. Say one sentence about what is waiting and where. Do not summarize
the report in chat — the report is the summary, and restating it means the
human reads everything twice.

### 5. Resume from the human's decisions

```bash
npx tsx scripts/wrap.ts resume .wrap/<cycle-id>
```

Prints the verdicts as an instruction block. Act on it in priority order:
`rejected` first, then `modify`, then open questions the human answered
differently from your recommendation. Each one becomes work in the next
cycle, which ends in another `wrap` — so the chain of reports is also the
project's decision log.

## Configuration

`wrap.config.json` at the repo root. All keys optional; defaults in
`templates/wrap.config.default.json`. Project config wins over user config
(`~/.config/wrap/config.json`), which wins over defaults.

```jsonc
{
  "evidence": {
    "viewports": [[1440, 900], [390, 844]],
    "themes": ["light", "dark"],
    "baseRef": "origin/main",
    "recording": { "format": "gif", "maxSeconds": 20, "captions": true },
    "mask": [".timestamp", "[data-avatar]"]
  },
  "rationale": {
    "minDecisions": 1,
    "requireAlternatives": true,    // every decision lists what it beat
    "requireSelfCritique": true,    // the case against what you shipped
    "selfAnswerFirst": true         // grill-me rule 3, enforced by verify
  },
  "review": { "mode": "server", "port": 7391, "requireVerdictOnEach": true },
  "sections": ["summary","decisions","architecture","visual","interaction","risks","questions"],
  "strictness": "standard"          // lenient | standard | strict
}
```

`strictness: strict` fails `verify` on any missing evidence, any `null`
confidence, and any decision without a self-critique. Use it in CI.

## Staying current across agents

One source of truth, mechanically propagated:

```bash
npx tsx scripts/wrap.ts sync
```

Rewrites the managed block in `CLAUDE.md`, `AGENTS.md`, `.cursorrules`, and
any path in `config.sync.targets`, between markers:

```
<!-- wrap:begin v2.0.0 --> ... <!-- wrap:end -->
```

Anything outside the markers is left alone, so hand-written project context
survives. `wrap sync --check` exits non-zero when a target drifts from the
skill version — wire it into CI or a pre-commit hook and the adapters can
never silently fall behind. Agents read their own native file; none of them
need to know the others exist.

## Failure modes to avoid

- **Narrating instead of showing.** "Updated the nav" with no screenshot is
  not a handoff. If you could not capture it, say why in `evidence.gaps[]`.
- **Decisions that were never decisions.** "Used TypeScript because the repo
  is TypeScript" is noise. Cut it.
- **Burying a reversal.** If you changed your mind mid-cycle, that belongs in
  `reversals[]` where it is the most informative thing in the report.
- **Asking what you could look up.** The fastest way to make the human stop
  reading these.
- **Wrapping incomplete work.** `wrap` is a review gate, not a status update.
  If it isn't done, say it isn't done.

## Reference

- `reference/rationale.md` — writing decisions, self-critique, open questions
- `reference/capture.md` — per-agent screenshot/recording tooling
- `reference/diagrams.md` — mermaid conventions for before/after architecture
- `templates/handoff.schema.json` — the full contract
