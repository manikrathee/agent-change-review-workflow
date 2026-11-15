# Architecture and data-flow diagrams

The diagram answers one question: **what is structurally different now?** If
nothing structural changed, there is no diagram — a picture of an unchanged
architecture is a waste of the human's attention.

Mermaid, inline in `handoff.json` as `before`/`after` source strings. The
renderer draws both and offers an overlay toggle.

## Conventions

- **Left to right** for request flow; **top to bottom** for build/deploy.
- **Mark the delta.** Changed nodes get `:::changed`, added get `:::added`,
  removed get `:::removed`. The renderer supplies the class styles so colors
  stay consistent across every report.
- **Label edges with what crosses them**, not with verbs. `S3 object` beats
  `fetches`.
- **Keep it under ~12 nodes.** Beyond that it's an architecture document, not a
  change diagram — link to the doc and diagram only the part that moved.
- **Same layout in both halves.** Keep node order identical so the eye can
  diff them. Reshuffling the graph hides the change you're trying to show.

## Example — the delta is the point

```mermaid
flowchart LR
  push[git push branch] --> gha[GitHub Action]
  gha --> build[Build with base=/branch/]
  build --> s3[(S3: staging bucket)]
  gha --> pr[PR comment with URL]
  viewer([Viewer]) --> cf[CloudFront]
  cf --> fn[CloudFront Function: basic auth]:::added
  fn --> s3
  classDef added stroke-dasharray:4 3,stroke-width:2px;
```

Paired with a `before` that routes `cf --> s3` directly, the reader sees the
entire change in one glance: a new check between the distribution and the
bucket.

## Pairing diagrams with reasoning

Every diagram carries a `why` that is rendered **beside** it, not beneath a
fold. The diagram shows the shape; the `why` explains the choice:

> Auth sits at the distribution rather than in the build because preview
> artifacts are plain static files — anything baked in at build time is
> readable by whoever reaches the object. Enforcing per-request keeps the
> bucket private and means rotating the credential doesn't require a rebuild
> of every live branch.

That adjacency is the whole point of the format. A diagram on one page and its
rationale on another gets read as two things, and the second one gets skipped.
