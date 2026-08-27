# `@shikijs/stream` — React renderer frame cost

Minimal reproduction for [shikijs/shiki](https://github.com/shikijs/shiki): `ShikiStreamRenderer`
from `@shikijs/stream/react` re-reconciles the entire token list on every chunk, which makes long
code blocks (the common case for LLM output) far more expensive to stream than they need to be.

## Run

```bash
pnpm install
pnpm dev
```

Open the page and press **Run benchmark**. It streams a ~640-line TypeScript block
32 bytes per animation frame, three ways:

| arm | what it does |
|---|---|
| `no highlighting (floor)` | `<pre><code>{code}</code></pre>` — the cheapest possible baseline |
| `ShikiStreamRenderer (official)` | `@shikijs/stream/react` exactly as documented |
| `line-grouped + memo (reference)` | same tokens, grouped per line, frozen with `memo` |

The reference arm produces **byte-identical DOM** to the official one: lines are grouped with a
Fragment, so the rendered output is still one flat list of `<span>`s.

## What to look at

The first table is **deterministic** — React commit count, DOM mutation count, and created-node
count do not depend on machine speed or system load, and reproduce identically anywhere.

The second table is wall clock, run as **5 interleaved rounds** (each round rotates which arm goes
first, so a drifting system load hits every arm equally) and reported as median ± IQR. Timings only
mean something on an otherwise idle machine — keep the page focused and close other tabs.

## Result on my machine

M-series Mac, 120Hz, Chromium, `@shikijs/stream@4.4.3`, React 19.2. 783 frames, 5 rounds:

| renderer | React commits | DOM mutations | nodes created | wall clock | ×ideal |
|---|---|---|---|---|---|
| no highlighting (floor) | 783 | 782 | 1 | 15.33s ±0.61 | 2.36× |
| **ShikiStreamRenderer (official)** | 783 | **18516** | **12556** | **41.04s ±5.98** | **6.32×** |
| line-grouped + memo (reference) | 783 | 14593 | 9396 | 14.83s ±0.25 | **2.28×** |

The machine was under heavy load, so the floor itself is 2.36× its ideal wall clock — that
inflates every row equally. The point is the relative standing: **the line-grouped arm is
indistinguishable from doing no highlighting at all, while the official renderer takes 2.7× longer.**

Commit counts are identical, so React's automatic batching is already coalescing the per-token
`setState` calls. DOM mutations differ by only 27% while wall clock differs by 177%, which puts the
cost in reconciliation — every commit walks the whole flat token list.

## Benchmarking a patched renderer

To measure a change to `ShikiStreamRenderer` itself, build it and add a fourth arm:

```bash
# in a shiki checkout
cd packages/stream && pnpm build
cp -R dist/react.mjs dist/shared /path/to/this-repo/src/pr/
```

```jsx
// src/main.jsx
import { ShikiStreamRenderer as Patched } from './pr/react.mjs'

// add to `runs`, next to the official arm:
async 'ShikiStreamRenderer (patched)'() {
  let ctl
  const src = new ReadableStream({ start(c) { ctl = c } })
  const stream = src.pipeThrough(new CodeToTokenTransformStream({ highlighter: hl, ...opts, allowRecalls: true }))
  const el = prof(<Patched stream={stream} />)
  return drive((c) => { ctl.enqueue(c); return el })
},
```

Result for [shikijs/shiki#1311](https://github.com/shikijs/shiki/pull/1311), same 783 frames / 5 interleaved rounds:

| renderer | DOM mutations | nodes created | wall clock |
|---|---|---|---|
| no highlighting (floor) | 782 | 1 | 15.49s ±0.17 |
| `ShikiStreamRenderer` on `main` | 18516 | 12556 | 29.21s ±7.83 |
| `ShikiStreamRenderer` with the PR | 18516 | 12556 | 15.52s ±0.41 |
| line-grouped + memo (reference) | 14593 | 9396 | 15.27s ±0.02 |

DOM counts are unchanged by the PR — the win is entirely in reconciliation.
