# Examples

## staging-branch-previews

A complete `handoff.json` plus its media, produced for a branch-preview deploy
cycle on a static site. Render it to see the review UI:

```bash
npx tsx ../scripts/wrap.ts render examples/staging-branch-previews
```

It exercises every section the renderer knows about: a reversal
(Lambda@Edge → CloudFront Function), four decisions with alternatives and
self-critiques, a before/after architecture diagram, a screenshot pair, a
captioned recording, named evidence gaps, and three open questions carrying
recommendations and `selfAnswered` provenance.

The screenshots and the recording in this example are hand-authored SVGs —
that cycle was never actually run, so there was nothing live to capture. Treat
them as a demonstration of the format, not as captured evidence.
