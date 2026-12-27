// fuzz.mjs ADDON SEED [SECONDS] [KINDS]: random gestures in a throwaway browser with a full sidebar,
// a check after each. Stops at the first lasting difference and prints the steps before it.
// KINDS: letters of the steps to use (default all). SLOW=700: the browser answers that many ms late.
// TRACE=20: the last calls and events on a failure.
import fs from 'node:fs'
import path from 'node:path'
import { start, sidebar, sleep } from './browser.mjs'
const [addon, seedArg, secs = '45', kinds = 'dmsfcupxnorq'] = process.argv.slice(2)
let seed = +seedArg
const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
const pick = a => a[Math.floor(rnd() * a.length)]
const fixture = path.join(path.dirname(new URL(import.meta.url).pathname), 'fixture.json')
const { settings, css, layout } = JSON.parse(fs.readFileSync(fixture))
const br = await start({ addon, headless: true, settings: { ...settings, warnOnMultiTabClose: 'none' }, css })
const sb = await sidebar(br, layout)
let s = await sb.settle(3000 + 8 * (process.env.SLOW || 0))
await sb.trace(+(process.env.SLOW || 0))
const label = r => (typeof r === 'string' ? r[0] + (s.tabs[r.slice(1)]?.name ?? r) : (s.tabs[r]?.name ?? r))
const log = []
if (s.errs.length) { console.log('BAD at the start', s.errs.slice(0, 5)); br.stop(); process.exit(1) }
const rowsNow = () => [...s.bar, ...s.rows].filter(r => !/^s?#/.test(label(r)))
// what another extension does, with no word to Sidebery
const native = async () => {
  const all = Object.keys(s.tabs).map(Number).filter(i => /^T/.test(s.tabs[i].name))
  const id = pick(all)
  const k = pick(['unpin', 'pin', 'move', 'move2'])
  const n = Object.values(s.tabs).filter(t => t.pinned).length
  const to = s.tabs[id].pinned ? 1 + Math.floor(rnd() * (n - 1)) : n + Math.floor(rnd() * (all.length - n))
  const two = pick(all)
  const text = `other extension: ${k} ${label(id)} ${k.startsWith('move') ? to : ''}`
  const run = () => br.ev(`
    if (arg.k === 'unpin') await browser.tabs.update(arg.id, { pinned: false })
    if (arg.k === 'pin') await browser.tabs.update(arg.id, { pinned: true })
    if (arg.k === 'move') await browser.tabs.move(arg.id, { index: arg.to })
    if (arg.k === 'move2') { browser.tabs.move(arg.id, { index: arg.to }); await browser.tabs.move(arg.two, { index: arg.to }) }
  `, { k, id, to, two })
  return [text, run]
}
const steps = {
  d: () => { const a = pick(rowsNow()), b = pick(rowsNow()), f = pick([0.08, 0.5, 0.92]); return [`drag ${label(a)} to ${label(b)} at ${f}`, () => sb.fast(a, b, f)] },
  m: () => { // a selection, then a drag of it
    const a = pick(rowsNow().filter(r => typeof r === 'number')), b = pick(rowsNow().filter(r => typeof r === 'number')), c = pick(rowsNow()), f = pick([0.08, 0.5, 0.92])
    return [`select ${label(a)} .. ${label(b)}, drag it to ${label(c)} at ${f}`, async () => { await sb.press(a, { ctrlKey: true }); await sleep(50); await sb.press(b, { shiftKey: true }); await sleep(100); await sb.fast(b, c, f) }]
  },
  s: () => { const r = pick(rowsNow().filter(r => typeof r === 'string')); return [`click head ${label(r)}`, () => sb.press(r)] },
  f: () => { const r = pick(rowsNow().filter(r => s.tabs[r])); return [`fold arrow ${label(r)}`, () => sb.press('f' + r)] },
  c: () => { const r = pick(rowsNow().filter(r => typeof r === 'number')); return [`click ${label(r)}`, () => sb.press(r)] },
  u: () => { const a = pick(rowsNow()), b = pick(rowsNow()), c = pick(rowsNow()), d = pick(rowsNow()); return [`two drags in a row: ${label(a)} to ${label(b)}, ${label(c)} to ${label(d)}`, async () => { await sb.fast(a, b, 0.92); await sb.fast(c, d, 0.5) }] },
  p: () => { const r = pick(rowsNow().filter(r => typeof r === 'number')); return [`middle click ${label(r)}`, () => sb.press(r, { button: 1 })] },
  // new tabs that close at once: the browser refuses to move a tab that is gone
  q: () => { const gap = pick([10, 90, 150, 195]); return [`a new tab closes after ${gap} ms, two more open`, () => br.ev(`
    const t = await browser.tabs.create({ url: arg.a, active: false, index: 45 })
    await new Promise(r => setTimeout(r, arg.gap))
    await browser.tabs.remove(t.id)
    for (const url of [arg.b, arg.c]) await browser.tabs.create({ url, active: false, index: 45 })
  `, { gap, a: br.page('T' + (700 + log.length)), b: br.page('T' + (800 + log.length)), c: br.page('T' + (1100 + log.length)) })] },
  // many panel tabs close at once and a pinned tab is dragged right after
  x: () => {
    const plain = s.rows.filter(r => typeof r === 'number'), at = Math.floor(rnd() * plain.length)
    const ids = plain.slice(at, at + pick([2, 4, 9])), a = pick(s.bar.filter(r => typeof r === 'number' && !ids.includes(r) && /^T/.test(label(r)))), b = pick(rowsNow().filter(r => !ids.includes(r))), f = pick([0.08, 0.5, 0.92]), gap = pick([0, 30, 150])
    if (plain.length < 12) return [`tabs open`, () => br.ev(`for (let i = 0; i < 25; i++) await browser.tabs.create({ url: arg + (2000 + Math.floor(Math.random() * 1e5)), active: false, discarded: true })`, br.page('T'))]
    return [`close ${ids.map(label).join(' ')}, ${gap} ms on drag ${label(a)} to ${label(b)} at ${f}`, async () => { await br.ev(`await browser.tabs.remove(arg)`, ids); await sleep(gap); await sb.fast(a, b, f) }]
  },
  n: native,
  o: () => { const r = pick(Object.keys(s.tabs).map(Number)); return [`a tab opens from ${label(r)}`, () => br.ev(`await browser.tabs.create({ url: arg.u, openerTabId: arg.r, active: false })`, { u: br.page('T' + (900 + log.length)), r })] },
  r: async () => { const [t1, r1] = steps.d(); const [t2, r2] = await native(); const gap = pick([0, 10, 40, 100]); return [`${t1} and, ${gap} ms on, ${t2}`, async () => { const p = r1(); await sleep(80 + gap); await Promise.all([p, r2()]) }] },
}
const end = Date.now() + secs * 1000
let n = 0
const soft = new Map()
while (Date.now() < end) {
  const made = await steps[pick(kinds.split(''))]()
  if (/undefined/.test(made[0])) continue
  log.push(made[0]); n++
  const before = s
  try { await made[1]() } catch (e) {
    // a row that scrolled away is no fault; a step that cannot run at all is one of this script
    if (/TypeError|ReferenceError/.test(e.message)) { console.log('BAD step', made[0], e.message); br.stop(); process.exit(1) }
    log[log.length - 1] += ' (' + e.message.slice(0, 80) + ')'
  }
  await sleep(120)
  s = await sb.settle(2000 + 8 * (process.env.SLOW || 0))
  // saved data that lags behind matters only after a restart: counted, not fatal
  for (const e of s.errs.filter(e => / saved /.test(e))) if (!soft.has(e)) soft.set(e, `step ${n}: ${made[0]}`)
  s.errs = s.errs.filter(e => !/ saved /.test(e))
  // only a click, a middle click or a close may activate another tab, and that opens its groups
  if (!/^(click|middle|close|fold)/.test(made[0]) && s.active !== before.active) s.errs.push(`active: ${label(before.active)} before, ${label(s.active)} now`)
  if (s.errs.length) {
    console.log(`BAD seed ${seedArg} step ${n}: ${made[0]}`)
    console.log(s.errs.slice(0, 5).map(e => '   ' + e.slice(0, 300)).join('\n'))
    console.log('   before it:', log.slice(-6, -1).join(' | '))
    if (process.env.TRACE) {
      const names = Object.fromEntries(Object.entries(s.tabs).map(([k, t]) => [k, t.name]))
      console.log((await sb.traced(+process.env.TRACE)).map(l => '   . ' + l.replace(/\b\d{2,}\b/g, m => names[m] ?? m)).join('\n'))
    }
    if (process.env.KEEP) { console.log(JSON.stringify({ before, after: s })) }
    br.stop(); process.exit(1)
  }
}
console.log(`ok   seed ${seedArg}: ${n} steps` + (soft.size ? `, ${soft.size} saves behind, first ${[...soft][0].join(' at ')}` : ''))
br.stop(); process.exit()
