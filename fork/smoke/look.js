// Runs in an extension page (sb: the sidebar's window, Tabs: its state). Reads the sidebar's list, the
// browser's tabs, the saved data and the rows on screen, and lists every way in which they disagree.
// The rows a list should hold are worked out here on their own, not with Sidebery's code.
const doc = sb.document
const { Sidebar } = sb.getSideberyState()
const list = Tabs.list
const byId = Object.fromEntries(list.map(t => [t.id, t]))
const nat = await browser.tabs.query({ currentWindow: true })
const errs = []
const name = t => (/\/(T\d+)$/.exec(t?.url ?? '')?.[1] ?? '#' + t?.id)
const row = (t, i) => name(t) + (t.pinned ? '*' : '')
const natural = nat.map(row).join(' ')
const own = list.map(row).join(' ')
if (natural !== own) {
  const at = nat.findIndex((t, i) => row(t) !== (list[i] ? row(list[i]) : ''))
  errs.push('order: from place ' + at + ' the browser has ' + nat.slice(at, at + 6).map(row).join(' ') + ' and the sidebar ' + list.slice(at, at + 6).map(row).join(' '))
}
const active = nat.find(t => t.active)
if (active && !byId[active.id]?.active) errs.push(name(active) + ': active in the browser, not in the sidebar')
const firstPlain = list.findIndex(t => !t.pinned)
if (firstPlain !== -1 && list.slice(firstPlain).some(t => t.pinned)) errs.push('order: ' + name(list[firstPlain]) + ' is not pinned and stands before pinned tabs')

const up = t => {
  const out = []
  for (let p = byId[t.parentId], n = 0; p && n < 50; n++, p = byId[p.parentId]) out.push(p)
  return out
}
const under = t => list.filter(o => up(o).includes(t))
for (const [i, t] of list.entries()) {
  const n = name(t)
  if (t.index !== i) errs.push(`${n}: index ${t.index} at place ${i}`)
  if (t.moving !== undefined) errs.push(`${n}: still marked as moving`)
  const p = byId[t.parentId]
  if (t.parentId !== -1) {
    if (!p) errs.push(`${n}: its parent is gone`)
    else if (t.pinned) errs.push(`${n}: pinned and under ${name(p)}`)
    else if (p.index >= t.index) errs.push(`${n}: stands before its parent ${name(p)}`)
    else if (t.lvl !== (p.pinned ? 0 : p.lvl + 1)) errs.push(`${n}: level ${t.lvl} under level ${p.lvl}`)
  } else if (t.lvl !== 0) errs.push(`${n}: level ${t.lvl} with no parent`)
  const kids = list.some(o => o.parentId === t.id)
  if (t.isParent !== kids) errs.push(`${n}: isParent ${t.isParent}`)
  if (!!t.invisible !== up(t).some(a => a.folded)) errs.push(`${n}: invisible ${t.invisible}`)
  for (const k of ['lvl', 'isParent', 'folded', 'pinned', 'sel']) if (t.reactive[k] !== t[k]) errs.push(`${n}: shows ${k} ${t.reactive[k]}, has ${t[k]}`)
  if (!t.pinned) {
    const run = []
    for (let j = i + 1; j < list.length && list[j].lvl > t.lvl; j++) run.push(list[j].id)
    if (run.join() !== under(t).map(o => o.id).join()) errs.push(`${n}: its branch is not together`)
  }
  if (!/^http/.test(t.url)) continue
  const saved = await browser.sessions.getTabValue(t.id, 'data').catch(() => null)
  const marks = (seps, end) => JSON.stringify([(seps ?? []).map(h => [h.name, !!h.folded, !!h.box, h.color ?? null]), end || 0])
  if ((saved?.parentId ?? -1) !== t.parentId || !!saved?.folded !== !!t.folded) errs.push(`${n}: saved parent or fold differs, saved ${saved?.parentId} ${saved?.folded}, now ${t.parentId} ${t.folded}`)
  if (marks(saved?.seps, saved?.sepEnd) !== marks(t.seps, t.sepEnd)) errs.push(`${n}: saved groups differ`)
  if (marks(t.reactive.seps, t.reactive.sepEnd) !== marks(t.seps, t.sepEnd)) errs.push(`${n}: shown groups differ`)
}

// the groups of one list of siblings; every container must have its end, and every end its container
const scope = t => (t.pinned ? 'pinned' : 'c' + t.parentId)
const scopes = Map.groupBy(list, scope)
const boxed = new Set()
const groups = []
for (const sibs of scopes.values()) {
  const open = []
  for (const t of sibs) {
    for (const h of t.seps ?? []) if (h.box) open.push({ h, from: t })
    for (let k = t.sepEnd || 0; k--; ) {
      const g = open.pop()
      if (!g) errs.push(`${name(t)}: ends a container that never began`)
      else {
        boxed.add(g.h)
        groups.push({ name: g.h.name, folded: !!g.h.folded, tabs: sibs.slice(sibs.indexOf(g.from), sibs.indexOf(t) + 1).map(name) })
      }
    }
  }
  for (const g of open) errs.push(`container "${g.h.name}" on ${name(g.from)} never ends`)
}

const hidden = new Set()
const rowsOf = tabs => {
  const stacks = {}
  const out = []
  for (const t of tabs) {
    const st = (stacks[scope(t)] ??= [])
    const shut = hidden.has(t.parentId)
    for (const h of t.seps ?? []) {
      const box = boxed.has(h)
      if (!box) while (st.length && !st.at(-1).box) st.pop()
      if (!shut && !st.some(g => g.folded)) out.push('s' + t.id)
      st.push({ box, folded: !!h.folded })
    }
    if (shut || st.some(g => g.folded)) hidden.add(t.id)
    else out.push(t.id)
    for (let k = t.sepEnd || 0; k--; ) {
      const last = st.findLastIndex(g => g.box)
      if (last !== -1) st.length = last
    }
  }
  return out
}
const panel = Sidebar.activePanelId
const pin = t => up(t).find(a => a.pinned)
const inBar = nat.filter(t => t.pinned).flatMap(t => [byId[t.id], ...list.filter(o => !o.pinned && !o.invisible && pin(o)?.id === t.id)]).filter(t => t && (!t.pinned || t.panelId === panel))
const wantBar = rowsOf(inBar)
const wantList = rowsOf(list.filter(t => !t.pinned && !t.invisible && !pin(t) && t.panelId === panel))
const drawn = sel => [...doc.querySelectorAll(sel)].map(el => (el.matches('.sep-row, .TabSep') ? 's' + el.dataset.dndId : +el.id.replace('tab', '')))
const bar = drawn('.PinnedTabsBar .Tab, .PinnedTabsBar .sep-row')
const rows = drawn('.TabList > .Tab, .TabList > .TabSep')
const label = r => (typeof r === 'string' ? 's' + name(byId[r.slice(1)]) : name(byId[r]))
if (bar.join() !== wantBar.join()) errs.push(`pinned list shows ${bar.map(label).join(' ')}, should show ${wantBar.map(label).join(' ')}`)
if (rows.join() !== wantList.join()) errs.push(`panel shows ${rows.map(label).join(' ')}, should show ${wantList.map(label).join(' ')}`)
for (const el of doc.querySelectorAll('.Tab')) {
  if (el.classList.contains('-hidden') || el.style.transform || el.style.pointerEvents === 'none') errs.push(`${label(+el.id.replace('tab', ''))}: an animation did not end`)
}
return {
  errs,
  bar,
  rows,
  sel: list.filter(t => t.sel).map(t => t.id),
  active: active?.id,
  groups,
  native: natural,
  tabs: Object.fromEntries(list.map(t => [t.id, { name: name(t), pinned: t.pinned, parent: t.parentId, folded: t.folded, active: t.active, discarded: !!t.discarded, color: t.customColor }])),
}
