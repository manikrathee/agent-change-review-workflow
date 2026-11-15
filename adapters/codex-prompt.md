# One-shot prompt (agents with no skill loader)

For tools that read neither SKILL.md nor AGENTS.md, paste this. It is
deliberately the same contract — the JSON is what makes the skill portable, not
the prose around it.

---

The implementation is done. Do not summarize it in chat. Produce a handoff:

1. Run `git diff --stat $BASE...HEAD` and `git log --oneline $BASE...HEAD`. Read
   the real diff of every file you are about to describe. Run the tests and the
   build; record real numbers or `null`, never estimates.

2. Write `.wrap/<cycle-id>/handoff.json` against the schema in
   `wrap/templates/handoff.schema.json`. The parts that matter:

   - `decisions[]` — only choices a competent engineer could have made
     differently. Each needs `because`, `alternatives[]` with why each was
     rejected, `confidence` (honest — if everything is `high`, your calibration
     is broken), `reversibility`, and `blastRadius` naming what concretely
     breaks if you are wrong.
   - `selfCritique` on each decision — the strongest case *against* what you
     shipped. If that case is stronger than your reasoning, go fix it before
     wrapping. If you changed your mind mid-cycle, that goes in `reversals[]`
     and is the highest-signal thing in the report.
   - `evidence[]` — before/after screenshots at every configured viewport,
     recordings with `captions[]`, before/after mermaid for anything structural.
     Both halves of a pair captured in the same run, same fixture data. Each
     piece carries a `why` that renders beside it.
   - `openQuestions[]` — one recommendation each, and `selfAnswered.sources`
     proving you tried to resolve it from the codebase first. Asking me
     something that `git log` would have answered is the fastest way to make me
     stop reading these.
   - `evidenceGaps[]` for anything you could not capture, with the real reason.

3. `npx tsx wrap/scripts/wrap.ts verify .wrap/<id>` until clean, then `render`,
   then `review`.

4. Stop there. One sentence about what is waiting for me and where.
