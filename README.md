# wrap

End-of-cycle handoff for coding agents. Produces a review UI with the *why*
beside the evidence, and approve / reject / modify on every item.

This repo *is* the skill: `SKILL.md` is at the root. The skill is named `wrap`
regardless of what the repo is called, so install it under that name — that is
the name agents invoke.

## Install

```bash
git clone https://github.com/manikrathee/agent-change-review-workflow
cp -r agent-change-review-workflow ~/.claude/skills/wrap
```

Or vendor it into a project and point every agent at it from one source:

```bash
npx tsx path/to/skill/scripts/wrap.ts sync   # writes CLAUDE.md, AGENTS.md, .cursorrules
```

## Use

From the skill directory:

```bash
npx tsx scripts/wrap.ts init my-cycle      # scaffold
# agent fills .wrap/my-cycle/handoff.json + media/
npx tsx scripts/wrap.ts verify .wrap/my-cycle
npx tsx scripts/wrap.ts render .wrap/my-cycle
npx tsx scripts/wrap.ts review .wrap/my-cycle   # → review.json
npx tsx scripts/wrap.ts resume .wrap/my-cycle   # → next cycle's instructions
```

See `examples/` for a complete handoff you can render immediately.

## Why it stays current across agents

`handoff.json` is the contract; everything else is replaceable. Agents only
learn the schema, never the UI. `wrap sync` rewrites a marked block in each
agent's native config file from one source of truth, and `wrap sync --check`
exits non-zero on drift — wire it into CI and the adapters cannot silently
disagree.

Layout:

```
SKILL.md                      the instructions every agent reads
wrap.config.json              the knobs
templates/handoff.schema.json the contract
templates/report.template.html the review UI
scripts/wrap.ts               init | verify | render | review | resume | sync
reference/rationale.md        writing the why (grill-me rules, applied after the fact)
reference/capture.md          screenshot/recording tooling per agent
reference/diagrams.md         before/after mermaid conventions
adapters/                     CLAUDE.md, AGENTS.md, one-shot prompt
```
