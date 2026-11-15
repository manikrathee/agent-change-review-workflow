# Writing the "why"

The screenshots prove *what* changed. This file is about the part that makes a
handoff worth a human's attention: *why*, in a form they can argue with.

## What qualifies as a decision

> A decision belongs in the report if a competent engineer, given the same
> brief, could reasonably have chosen otherwise.

| Not a decision | A decision |
|---|---|
| "Used TypeScript — the repo is TypeScript" | "Kept the auth check at the edge rather than in the build step — branch previews need it enforced per-request, not baked into artifacts" |
| "Named the function `handleSubmit`" | "Made submit optimistic — the p95 round trip is 600ms and the failure path is a cheap rollback" |
| "Added a test" | "Tested at the integration seam rather than unit-mocking the S3 client — the bug class we keep hitting is in the wiring, not the logic" |

If you cannot name a real alternative, cut the entry. A report padded with
non-decisions trains the human to skim, and then they skim the one that mattered.

## The four grill-me rules, applied after the fact

Matt Pocock's `/grill-me` interrogates a plan before building. The same rules
apply to interrogating finished work — the direction is reversed but the
discipline is identical.

**1. One at a time.** The review UI renders open questions sequentially. A
human faced with seven simultaneous decisions answers none of them well.

**2. Every question ships a recommended answer.** Never present a naked
question. `recommendation` + `reasoning` are required fields precisely so the
human's cheapest action is "accept" and their expensive action is "disagree" —
not the reverse. If you cannot recommend, you have not thought about it enough
to escalate it.

**3. Never ask what you can find yourself.** Before an open question is
allowed into the report, fill `selfAnswered`:

```jsonc
"selfAnswered": {
  "attempted": true,
  "sources": ["git log --oneline -- infra/", "README.md#deploys", "package.json"],
  "whyEscalated": "Repo has no precedent for staging auth — both patterns are absent, so this is a preference, not a convention."
}
```

`attempted: false` fails `verify` under `strictness: strict`. The question
"what's your AWS region?" when `.github/workflows/deploy.yml` says
`us-east-1` is the single fastest way to make these reports ignorable.

**4. Exit only on confirmed shared understanding.** The cycle is open until
`review.json` exists. An unreviewed handoff is not a completed cycle.

## The inversion: grill your own work

grill-me stops at the plan. Add this step, which nothing upstream covers.

For each decision, write `selfCritique` — the strongest honest case *against*
what you shipped. Not a hedge ("this could be improved"), an argument:

> **Shipped:** Lambda@Edge for basic auth on the staging distribution.
> **Case against:** Lambda@Edge is built for complex request manipulation, not
> for putting a password on a static site. CloudFront Functions run at the edge
> with sub-millisecond startup, cost $0.10/M instead of $0.60/M, propagate in
> seconds rather than minutes, and have no us-east-1 management restriction.
> Basic auth fits inside their JS subset via `atob()`. For this use case the
> simpler primitive is strictly better.

Then the rule that gives it teeth:

> **If the case against is stronger than your reasoning, the cycle is not
> finished.** Go change it, then wrap.

A `selfCritique` you wrote and then acted on becomes a `reversals[]` entry.
Those are the highest-signal items in any handoff — they tell the human the
agent's judgment is live, not decorative. Never bury one.

## Calibrating confidence

Required on every decision, and it must be load-bearing.

| level | means | the human should |
|---|---|---|
| `high` | Verified: tests cover it, or you ran it, or the codebase already settles it | skim |
| `medium` | Reasoned but unverified; a plausible alternative exists | read the alternatives |
| `low` | A judgment call you want challenged | look hard, this is why the report exists |

An all-`high` report is a report nobody reads carefully the next time. If
everything is high confidence, either the cycle was trivial or the calibration
is broken.

## Reversibility and blast radius

These two fields decide how much of the human's attention each decision earns.
A `trivial`/`low` decision can be approved in bulk. A `one-way-door` decision
with a wide blast radius should be the first thing on screen regardless of how
small the diff is.

| reversibility | test |
|---|---|
| `trivial` | revert the commit, done |
| `moderate` | revert plus a migration or a cache flush |
| `hard` | data has changed shape, or consumers have adapted |
| `one-way-door` | public API, URL structure, stored data format, anything a third party now depends on |

Blast radius is concrete: name what breaks. "Could affect users" is not a blast
radius. "Every existing preview URL 404s; PR comments from before this change
point at dead links" is.
