import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { memo, Profiler } from 'react'
import { ShikiStreamRenderer } from '@shikijs/stream/react'
import { CodeToTokenTransformStream, ShikiStreamTokenizer } from '@shikijs/stream'
import { createHighlighterCoreSync, createCssVariablesTheme, getTokenStyleObject } from 'shiki/core'
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript'
import langTs from '@shikijs/langs/typescript'
import { CODE } from './corpus.js'

const theme = createCssVariablesTheme({ name: 'css-variables', variablePrefix: '--shiki-', fontStyle: true })
const hl = createHighlighterCoreSync({ themes: [theme], langs: [langTs], engine: createJavaScriptRegexEngine() })
const opts = { lang: 'typescript', theme: 'css-variables' }
for (let i = 0; i < 3; i++) hl.codeToHtml(CODE, opts) // warm up: compile every regex before timing

const CHUNK = 32
const stage = document.getElementById('stage')
let commits = 0
const count = () => { commits++ }
const prof = (el) => <Profiler id="x" onRender={count}>{el}</Profiler>
const root = createRoot(stage)
const raf = () => new Promise((r) => requestAnimationFrame(r))
const chunks = (s) => { const o = []; for (let i = 0; i < s.length; i += CHUNK) o.push(s.slice(i, i + CHUNK)); return o }
const q = (a, p) => a.slice().sort((x, y) => x - y)[Math.floor(a.length * p)]

// ---- baseline: no highlighting at all, just growing text
function Plain({ code }) { return <pre><code>{code}</code></pre> }

// ---- reference implementation: same tokens, but grouped per line and frozen with memo.
// Fragment keeps the DOM output byte-identical to the official renderer (a flat span list).
const Span = (t, i) => <span key={i} style={t.htmlStyle || getTokenStyleObject(t)}>{t.content}</span>
const Line = memo(({ toks }) => <>{toks.map(Span)}</>)

function LineGrouped({ done, cur }) {
  return (
    <pre className="shiki shiki-stream">
      <code>
        {done.map((toks, i) => <Line key={i} toks={toks} />)}
        <Line key="cur" toks={cur} />
      </code>
    </pre>
  )
}

async function drive(render) {
  const gaps = []
  const work = []
  let prev = null
  let muts = 0, added = 0
  commits = 0
  const ob = new MutationObserver((rs) => { muts += rs.length; for (const r of rs) added += r.addedNodes.length })
  ob.observe(stage, { childList: true, subtree: true, characterData: true, attributes: true })
  const started = performance.now()
  for (const c of chunks(CODE)) {
    const ts = await raf()
    if (prev !== null) gaps.push(ts - prev)
    prev = ts
    const t0 = performance.now()
    flushSync(() => root.render(render(c)))
    stage.getBoundingClientRect()          // force style + layout inside the measured window
    work.push(performance.now() - t0)
  }
  const elapsed = performance.now() - started
  ob.takeRecords(); ob.disconnect()
  return { gaps, work, elapsed, muts, added, commits }
}

// Measure the display's actual frame period so the "dropped" threshold adapts to
// 60Hz and 120Hz alike, instead of hardcoding one refresh rate.
async function measureFramePeriod() {
  const gaps = []
  let prev = null
  for (let i = 0; i < 240; i++) {
    const ts = await raf()
    if (prev !== null) gaps.push(ts - prev)
    prev = ts
  }
  return q(gaps, .5)
}

const runs = {
  async 'no highlighting (floor)'() {
    let acc = ''
    return drive((c) => { acc += c; return prof(<Plain code={acc} />) })
  },
  async 'ShikiStreamRenderer (official)'() {
    let ctl
    const src = new ReadableStream({ start(c) { ctl = c } })
    const stream = src.pipeThrough(new CodeToTokenTransformStream({ highlighter: hl, ...opts, allowRecalls: true }))
    const el = prof(<ShikiStreamRenderer stream={stream} />)
    return drive((c) => { ctl.enqueue(c); return el })  // el is wrapped below
  },
  async 'line-grouped + memo (reference)'() {
    const tk = new ShikiStreamTokenizer({ highlighter: hl, ...opts })
    let done = [], pending = [], cur = []
    // ShikiStreamTokenizer.enqueue is declared async but is synchronous inside,
    // so the same work can be done during render without an extra commit.
    return drive((c) => {
      const lines = (tk.lastUnstableCodeChunk + c).split('\n')
      let unstable = []
      lines.forEach((line, i) => {
        const r = hl.codeToTokens(line, { ...opts, grammarState: tk.lastStableGrammarState })
        if (i === lines.length - 1) { unstable = r.tokens[0]; tk.lastUnstableCodeChunk = line; return }
        tk.lastStableGrammarState = r.grammarState
        pending.push(...r.tokens[0], { content: '\n', offset: 0 })
        done = [...done, pending]
        pending = []
      })
      cur = pending.concat(unstable)
      return prof(<LineGrouped done={done} cur={cur} />)
    })
  },
}

const NAMES = Object.keys(runs)
const med = (a) => q(a, .5)
const iqr = (a) => q(a, .75) - q(a, .25)

document.getElementById('run').onclick = async (e) => {
  e.target.disabled = true
  const out = document.getElementById('out')
  const ROUNDS = 5
  const period = await measureFramePeriod()
  const limit = period * 1.5
  const acc = Object.fromEntries(NAMES.map((n) => [n, { elapsed: [], med: [], work: [], dropped: [], det: new Set() }]))

  // Interleaved: every round rotates the starting arm, so each renderer runs in
  // every position. A drifting system load then hits all arms equally instead of
  // systematically favouring whichever one happens to run first.
  for (let round = 0; round < ROUNDS; round++) {
    for (let k = 0; k < NAMES.length; k++) {
      const name = NAMES[(round + k) % NAMES.length]
      out.innerHTML = `round ${round + 1}/${ROUNDS} — ${name}…`
      const r = await runs[name]()
      const a = acc[name]
      a.elapsed.push(r.elapsed)
      a.med.push(q(r.gaps, .5))
      a.work.push(r.work.reduce((x, y) => x + y, 0))
      a.dropped.push(r.gaps.filter((g) => g > limit).length)
      a.det.add(`${r.commits}|${r.muts}|${r.added}`)
      a.frames = r.gaps.length + 1
      flushSync(() => root.render(null))
      await raf()
    }
  }

  const hz = Math.round(1000 / period)
  const det = (n) => [...acc[n].det][0].split('|')
  const stable = NAMES.every((n) => acc[n].det.size === 1)
  const frames = acc[NAMES[0]].frames
  out.innerHTML = `<p>${frames} frames × one 32B chunk, ${ROUNDS} interleaved rounds. Display ≈ <b>${hz}Hz</b> (idle frame ${period.toFixed(1)}ms).</p>`
    + `<p>Counters below are <b>deterministic</b> — identical on any machine, unaffected by load. ${stable ? '<b>All ' + ROUNDS + ' rounds agreed exactly.</b>' : '<b style="color:#c00">Rounds disagreed — see console.</b>'}</p>`
    + '<table><tr><th>renderer</th><th>React commits</th><th>DOM mutations</th><th>nodes created</th></tr>'
    + NAMES.map((n) => { const d = det(n); return `<tr><td>${n}</td><td><b>${d[0]}</b></td><td><b>${d[1]}</b></td><td><b>${d[2]}</b></td></tr>` }).join('')
    + '</table>'
    + `<p>Timings are median ± IQR across ${ROUNDS} rounds, and are only meaningful on an idle machine. Ideal wall clock: ${(frames * period / 1000).toFixed(1)}s.</p>`
    + '<table><tr><th>renderer</th><th>wall clock</th><th>×ideal</th><th>synchronous JS</th></tr>'
    + NAMES.map((n) => { const a = acc[n]; return `<tr><td>${n}</td><td>${(med(a.elapsed) / 1000).toFixed(2)}s <small>±${(iqr(a.elapsed) / 1000).toFixed(2)}</small></td><td><b>${(med(a.elapsed) / (frames * period)).toFixed(2)}×</b></td><td>${med(a.work).toFixed(0)}ms <small>±${iqr(a.work).toFixed(0)}</small></td></tr>` }).join('')
    + '</table>'
    + '<p><small>“synchronous JS” only covers work inside the measured <code>flushSync</code>; the official renderer does its work in stream microtasks outside that window, so its number is an undercount — wall clock is the fair comparison.</small></p>'
    + '</table>'
  console.table(NAMES.map((n) => ({ name: n, det: [...acc[n].det].join(' ; '), elapsed: acc[n].elapsed.map((x) => Math.round(x)).join(','), dropped: acc[n].dropped.join(',') })))
  e.target.disabled = false
}
