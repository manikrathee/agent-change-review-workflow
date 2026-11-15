# Capturing evidence

The handoff schema is the same everywhere; only the capture tooling differs per
agent. Detect what you have, use the first available row, and record which one
you used in `cycle.agent`.

## Tool matrix

| Agent / environment | Screenshots | Recording | Notes |
|---|---|---|---|
| Claude Code + Chrome MCP | `mcp__claude-in-chrome__computer` (`screenshot`) | `mcp__claude-in-chrome__gif_creator` | Real Chrome, real sign-ins. Best for authed flows like a staging preview behind basic auth. |
| Claude Code + built-in browser | `mcp__*Claude_Browser__computer` | none — capture a frame sequence and assemble | Separate sign-in store from your Chrome. |
| Claude Code desktop control | `mcp__*computer_screenshot` | frame sequence | Only when the change is in a native app, not a web page. |
| Codex / GPT / any CLI agent | Playwright (`page.screenshot`) | `page.video` or `playwright-video` | The portable path. Prefer this when writing scripts other agents will reuse. |
| Headless CI | Playwright in Docker | Playwright trace → gif | Deterministic; pin the browser version. |
| No browser available | n/a | n/a | Record in `evidenceGaps[]` with the reason. Do not fake it. |

## The before/after protocol

The single most common defect in these reports is a before-shot that doesn't
match its after-shot. Both halves must be captured in the **same run**:

```bash
git stash push --include-untracked
git checkout "$BASE_REF" --quiet
npm run build && npx tsx .wrap/capture.ts --label before
git checkout - --quiet
git stash pop
npm run build && npx tsx .wrap/capture.ts --label after
```

Hold constant across the pair:

- **Viewport** — every entry in `config.evidence.viewports`, same order
- **Theme** — every entry in `config.evidence.themes`
- **Seed data** — same fixture, same ordering, same locale, same timezone
- **Scroll position** and any expanded/collapsed state
- **Masks** — apply `config.evidence.mask` selectors to both halves

A diff caused by different fixture data is worse than no diff at all: it costs
the human the time to notice it's noise, and it costs the report credibility.

```ts
// .wrap/capture.ts — portable, works under Claude Code and Codex alike
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';

const cfg = JSON.parse(readFileSync('wrap.config.json', 'utf8'));
const label = process.argv[process.argv.indexOf('--label') + 1];

const browser = await chromium.launch();
for (const [width, height] of cfg.evidence.viewports) {
  for (const theme of cfg.evidence.themes) {
    const page = await browser.newPage({
      viewport: { width, height },
      colorScheme: theme,
      locale: 'en-US',
      timezoneId: 'America/Los_Angeles',
    });
    await page.goto(process.env.WRAP_URL ?? 'http://localhost:3000');
    for (const sel of cfg.evidence.mask ?? []) {
      await page.locator(sel).evaluateAll(els =>
        els.forEach(e => ((e as HTMLElement).style.visibility = 'hidden')));
    }
    await page.screenshot({
      path: `.wrap/media/${label}-${width}x${height}-${theme}.png`,
      fullPage: true,
    });
    await page.close();
  }
}
await browser.close();
```

## Recordings

A recording without captions is a 12-second video of a cursor moving. The human
cannot tell what they were supposed to notice.

- **3–20 seconds.** Longer than 20s means it's two recordings.
- **One journey per recording.** Not a tour.
- **Captions required** when `config.evidence.recording.captions` is true. Each
  caption is `{ atSeconds, text }` and names what to watch:
  `{ "atSeconds": 4.2, "text": "Auth challenge fires before any S3 object is served" }`
- **Start from a clean state.** Fresh page load, not mid-session.
- **Slow the input.** Playwright's default typing is faster than a human can
  read; use `delay: 60`.
- **gif for ≤10s, mp4/webm beyond that.** A 20s gif is a 40MB gif.

## What each change type owes

Enforced by `wrap verify`:

| change type | required |
|---|---|
| visual / UI | before + after at every configured viewport × theme |
| interaction / flow | recording with captions |
| architecture / data flow | before + after mermaid diagram |
| API / contract | request + response pair, before and after |
| internal refactor | diagram only if the shape changed; otherwise nothing |
| config / infra | the diff, plus a diagram if request routing changed |

## Honesty rules

- Never reuse a screenshot from earlier in the session. The code moved.
- Never hand-edit a screenshot. Annotate in the report layer instead, where the
  annotation is visibly separate from the capture.
- If capture failed, `evidenceGaps[]` with the actual reason: "staging
  CloudFront distribution was still propagating; preview URL 403'd at capture
  time." A named gap costs nothing. A silent one costs the report's credibility.
