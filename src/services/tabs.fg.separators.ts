// Fork addition (MattFor/sidebery): named separators and containers. A tab carries the groups
// that start on it (seps, outermost first) and how many containers end on it (sepEnd). A group
// holds siblings (tabs of one parent, or of one pinned list), each with its branch. A plain
// separator's group runs to the next plain separator on its level, or to the end of the
// container around it. A container runs to the tab whose end mark closes it, and containers
// nest. A folded group draws only its head row.
import { reactive } from 'vue'
import type * as T from 'src/types'
import * as Settings from 'src/services/settings'
import * as Sidebar from 'src/services/sidebar.fg'
import * as Tabs from 'src/services/tabs.fg'
import * as Selection from 'src/services/selection.fg'
import * as Logs from 'src/services/logs'
import * as Utils from 'src/utils'
import { NOID } from 'src/defaults'

export const SEP_NAME_MAX = 100
/** The most heads and end marks one tab holds: a guard against bad data from outside */
export const SEP_DEPTH_MAX = 16

/** The head whose name is being edited: the key of its row, which follows it from tab to tab */
export const sepEdit = reactive({ key: '' })

/** The row a tab's menu was opened on */
export const menuRow = { id: NOID as ID }

function keyOf(head: T.SepHead): string {
  return 's' + tokenOf(head).id
}

/** Start typing the name of one of a tab's heads */
export function editSep(tab: T.Tab, i: number): void {
  const head = tab.seps?.[i]
  sepEdit.key = head ? keyOf(head) : ''
  if (!head || !twins.includes(tokenOf(head))) twins = []
}

/** Containers made together in the pinned list and in the panel: the first name goes on all */
let twins: Token[] = []

/** Where the head being renamed is now: its tab and its place among that tab's heads */
export function sepEditing(): [ID, number] | undefined {
  if (!sepEdit.key) return
  for (const tab of Tabs.list) {
    const i = tab.seps?.findIndex(h => keyOf(h) === sepEdit.key) ?? -1
    if (i !== -1) return [tab.id, i]
  }
}

export type BoxPos = 'top' | 'mid' | 'end' | 'solo'
/** A container a row is drawn in */
export interface SepBox {
  /** the indent of its group, in tree levels from the row's edge */
  x: number
  pos: BoxPos
  /** how many containers lie inside it on this row */
  o: number
  /** how far its frame reaches below the row, in steps: frames that end together end one under the other */
  d: number
  /** its color, as CSS */
  c?: string
}

export interface SepRow {
  id: ID
  kind: 'sep' | 'tab' | 'branch'
  /** a separator row keeps its key while its head goes from tab to tab */
  key?: string
  /** a separator row: which of its tab's heads it is */
  i?: number
  name?: string
  folded?: boolean
  /** a folded separator: how many tabs its group hides */
  count?: number
  /** a tab drawn under its separator */
  first?: boolean
  /** a separator row: it heads a container */
  box?: boolean
  /** a separator row: the indent of its group, in tree levels */
  x?: number
  /** the containers the row is drawn in, outermost first */
  boxes?: SepBox[]
  /** how many containers end on this row */
  ends?: number
  /** a separator row: its group's color, as CSS */
  color?: string
}
export type PinnedRow = SepRow

interface Group {
  /** the tab its head is on, and the head's place among that tab's heads */
  tab: T.Tab
  i: number
  head: T.SepHead
  box: boolean
  members: T.Tab[]
  /** a container: the tab whose end mark closes it */
  end?: T.Tab
  outer?: Group
}
interface Parsed {
  groups: Group[]
  /** the groups a tab lies in, outermost first */
  of: Map<ID, Group[]>
}
const NO_GROUPS: Group[] = []

/** Siblings share a scope: the same parent, or the same pinned list */
function scopeOf(tab: T.Tab): string {
  if (tab.pinned) return Settings.state.pinnedTabsPosition === 'panel' ? 'p' + tab.panelId : 'p'
  if (!Settings.state.tabsTree || tab.parentId === NOID) return 'r' + tab.panelId
  return 'c' + tab.parentId
}

function siblings(tab: T.Tab): T.Tab[] {
  const scope = scopeOf(tab)
  return Tabs.list.filter(t => scopeOf(t) === scope)
}

/** Whether the list draws separators where this tab is drawn */
function drawsSeps(tab: T.Tab): boolean {
  return !tab.pinned || Sidebar.pinnedBranchesInBar()
}

/** Whether the pinned bar draws this tab's row */
export function inBar(tab: T.Tab): boolean {
  if (tab.pinned) return true
  return Sidebar.pinnedBranchesInBar() && !!Sidebar.getPinnedRoot(tab)
}

/**
 * A head stays the same head while it is renamed, folded or handed from tab to tab. Its token
 * says so: undo follows it, and its row keeps its place in the list.
 */
interface Token {
  id: number
}
const lineage = new WeakMap<T.SepHead, Token>()
let lineageSeq = 0

function tokenOf(head: T.SepHead): Token {
  let token = lineage.get(head)
  if (!token) lineage.set(head, (token = { id: ++lineageSeq }))
  return token
}

/** New heads of a tab take the tokens of the heads they replace */
function carryLineage(was: T.SepHead[] | undefined, now: T.SepHead[] | undefined): void {
  if (!was || !now) return
  const free = was.filter(h => lineage.has(h) && !now.includes(h))
  for (let k = 0; k < now.length && free.length; k++) {
    const h = now[k]
    if (lineage.has(h)) continue
    const inPlace = was.length === now.length && free.includes(was[k])
    const old = inPlace ? was[k] : free.find(o => o.name === h.name && o.box === h.box)
    if (!old) continue
    lineage.set(h, lineage.get(old) as Token)
    free.splice(free.indexOf(old), 1)
  }
}

/** Marks of 5.7.0.913: a separator heads a container when an end mark follows before the next head */
function legacyBox(sibs: T.Tab[], k: number): boolean {
  for (let j = k; j < sibs.length; j++) {
    if (j > k && sibs[j].seps) return false
    if (sibs[j].sepEnd) return true
  }
  return false
}

/**
 * The groups of one sibling list. An end mark closes the innermost open container. A container
 * head that no end mark closes counts as a plain separator; an end mark with no open container
 * counts for nothing. Neither is repaired: another extension may set the two marks apart.
 */
function parse(sibs: T.Tab[]): Parsed {
  const boxes = new Set<T.SepHead>()
  const open: T.SepHead[] = []
  for (let k = 0; k < sibs.length; k++) {
    for (const h of sibs[k].seps ?? []) if (h.box ?? legacyBox(sibs, k)) open.push(h)
    for (let n = sibs[k].sepEnd ?? 0; n > 0 && open.length; n--) boxes.add(open.pop() as T.SepHead)
  }

  const groups: Group[] = []
  const of = new Map<ID, Group[]>()
  let stack: Group[] = []
  for (const t of sibs) {
    const heads = t.seps ?? []
    for (let i = 0; i < heads.length; i++) {
      const box = boxes.has(heads[i])
      // a plain separator ends the plain group before it on its level
      let top = stack.length
      if (!box) while (top && !stack[top - 1].box) top--
      const g: Group = { tab: t, i, head: heads[i], box, members: [], outer: stack[top - 1] }
      stack = [...stack.slice(0, top), g]
      groups.push(g)
    }
    for (const g of stack) g.members.push(t)
    of.set(t.id, stack)
    for (let n = t.sepEnd ?? 0; n > 0; n--) {
      let at = stack.length - 1
      while (at >= 0 && !stack[at].box) at--
      if (at < 0) break
      stack[at].end = t
      stack = stack.slice(0, at)
    }
  }
  return { groups, of }
}

function lastOf(g: Group): T.Tab | undefined {
  return g.members[g.members.length - 1]
}

/** Marks from saved data, an item record or another extension, in today's form */
export function readMarks(m: T.SepMarks | undefined): { seps?: T.SepHead[]; sepEnd?: number } {
  if (!m) return {}
  let seps: T.SepHead[] | undefined
  if (Array.isArray(m.seps)) {
    seps = []
    for (const h of m.seps.slice(0, SEP_DEPTH_MAX) as Partial<T.SepHead>[]) {
      if (!h || typeof h.name !== 'string') continue
      const head: T.SepHead = { name: h.name.slice(0, SEP_NAME_MAX) }
      if (h.folded === true) head.folded = true
      if (typeof h.box === 'boolean') head.box = h.box
      if (sepColorOk(h.color)) head.color = h.color
      if (h.unload === true) head.unload = true
      seps.push(head)
    }
  } else if (typeof m.sep === 'string') {
    seps = [{ name: m.sep.slice(0, SEP_NAME_MAX) }]
    if (m.sepFolded === true) seps[0].folded = true
  }
  let end = m.sepEnd === true ? 1 : typeof m.sepEnd === 'number' ? Math.floor(m.sepEnd) : 0
  if (!(end > 0)) end = 0
  return {
    seps: seps?.length ? seps : undefined,
    sepEnd: Math.min(end, SEP_DEPTH_MAX) || undefined,
  }
}

/** A tab's marks for an item record. The heads are the tab's own: undo knows them again */
export function copyMarks(tab: T.Tab, into: T.SepMarks): void {
  if (tab.seps) into.seps = [...tab.seps]
  if (tab.sepEnd) into.sepEnd = tab.sepEnd
}

function sameHeads(a: T.SepHead[] | undefined, b: T.SepHead[] | undefined): boolean {
  if (!a || !b) return a === b
  if (a.length !== b.length) return false
  return a.every((h, i) => {
    const o = b[i]
    return (
      h === o ||
      (h.name === o.name &&
        !!h.folded === !!o.folded &&
        h.box === o.box &&
        h.color === o.color &&
        !!h.unload === !!o.unload)
    )
  })
}

/** Whether saved data holds these marks */
export function sameMarks(tab: T.Tab, data: T.SepMarks): boolean {
  const { seps, sepEnd } = readMarks(data)
  return sameHeads(tab.seps, seps) && (tab.sepEnd ?? 0) === (sepEnd ?? 0)
}

/** Heads are never changed in place: a change puts a new list on the tab */
export function setMarks(tab: T.Tab, seps: T.SepHead[] | undefined, end: number): void {
  if (seps && seps.length > SEP_DEPTH_MAX) seps = seps.slice(0, SEP_DEPTH_MAX)
  if (seps && !seps.length) seps = undefined
  end = Math.max(0, Math.min(SEP_DEPTH_MAX, Math.floor(end) || 0))
  // a head of another line that reads the same is still another head
  const lines = (h: T.SepHead, k: number) => {
    const now = lineage.get(h)
    return !now || now === lineage.get((tab.seps as T.SepHead[])[k])
  }
  const heads = sameHeads(tab.seps, seps) && (!seps || seps.every(lines))
  if (heads && (tab.sepEnd ?? 0) === end) return
  if (!heads) {
    carryLineage(tab.seps, seps)
    tab.seps = seps
    tab.reactive.seps = seps ? seps.map(h => ({ ...h })) : []
  }
  tab.sepEnd = end || undefined
  tab.reactive.sepEnd = end
  saved(tab)
}

export function setSeps(tab: T.Tab, seps: T.SepHead[] | undefined): void {
  setMarks(tab, seps, tab.sepEnd ?? 0)
}

export function setSepEnd(tab: T.Tab, end: number): void {
  setMarks(tab, tab.seps, end)
}

function saved(tab: T.Tab): void {
  Tabs.saveTabData(tab.id)
  Tabs.cacheTabsData()
  // The pinned list follows the marks by itself; the panel list draws them from its visible rows
  if (tab.pinned || (Sidebar.pinnedBranchesInBar() && Sidebar.getPinnedRoot(tab))) return
  Sidebar.recalcVisibleTabs(tab.panelId)
}

/** New marks of several tabs, worked out together and then set */
class Edit {
  private heads = new Map<T.Tab, T.SepHead[]>()
  private ends = new Map<T.Tab, number>()
  private front = new Map<T.Tab, T.SepHead[]>()

  headsOf(tab: T.Tab): T.SepHead[] {
    let list = this.heads.get(tab)
    if (!list) this.heads.set(tab, (list = [...(tab.seps ?? [])]))
    return list
  }
  drop(tab: T.Tab, head: T.SepHead): void {
    const list = this.headsOf(tab)
    const at = list.indexOf(head)
    if (at !== -1) list.splice(at, 1)
  }
  /** These heads go before the tab's own, in the order they are given: outermost first */
  toFront(tab: T.Tab, head: T.SepHead): void {
    const list = this.front.get(tab)
    if (list) list.push(head)
    else this.front.set(tab, [head])
  }
  addEnd(tab: T.Tab, n: number): void {
    this.ends.set(tab, (this.ends.get(tab) ?? tab.sepEnd ?? 0) + n)
  }
  apply(): void {
    const tabs = new Set([...this.heads.keys(), ...this.front.keys(), ...this.ends.keys()])
    for (const tab of tabs) {
      const heads = [...(this.front.get(tab) ?? []), ...(this.heads.get(tab) ?? tab.seps ?? [])]
      setMarks(tab, heads, this.ends.get(tab) ?? tab.sepEnd ?? 0)
    }
  }
}

/**
 * Marks of 5.7.0.913 and of the older door say nothing of a head's kind. Before a change that
 * could put a head between such a head and its end mark, each gets the kind it shows as.
 */
function settleKinds(sibs: T.Tab[]): void {
  if (!sibs.some(t => t.seps?.some(h => h.box === undefined))) return
  const kinds = new Map<T.SepHead, boolean>()
  for (const g of parse(sibs).groups) if (g.head.box === undefined) kinds.set(g.head, g.box)
  for (const t of sibs) {
    if (!t.seps?.some(h => kinds.has(h))) continue
    setSeps(
      t,
      t.seps.map(h => (kinds.has(h) ? { ...h, box: kinds.get(h) } : h))
    )
  }
}

function byScope(tabs: Iterable<T.Tab>): Map<string, T.Tab[]> {
  const scopes = new Map<string, T.Tab[]>()
  for (const t of tabs) {
    const scope = scopeOf(t)
    const list = scopes.get(scope)
    if (list) list.push(t)
    else scopes.set(scope, [t])
  }
  return scopes
}

/** Once the tabs are loaded: every head gets its kind */
export function settleAllKinds(): void {
  if (!Tabs.list.some(t => t.seps)) return
  for (const sibs of byScope(Tabs.list).values()) settleKinds(sibs)
}

/**
 * Rows in the order a list draws them, with separators put in and folded groups left out.
 * lvlOf: the indent of a tab, in tree levels; a branch row's own edge is one level in.
 */
export function withSeps(items: SepRow[], lvlOf: (tab: T.Tab) => number): SepRow[] {
  // Read every tab's marks, so a computed list follows them
  let any = false
  const shown: T.Tab[] = []
  for (const r of items) {
    const t = Tabs.byId[r.id]
    if (!t) continue
    const marked = t.reactive.seps.length > 0 || t.reactive.sepEnd > 0
    if (!drawsSeps(t)) continue
    if (marked || t.seps) any = true
    shown.push(t)
  }
  if (!any) return items

  const parsed = new Map<string, Parsed>()
  for (const [scope, sibs] of byScope(shown)) parsed.set(scope, parse(sibs))

  const around = new Map<ID, Group[]>()
  /** a hidden tab, and the head row that counts it */
  const hidden = new Map<ID, SepRow | undefined>()
  const headRow = new Map<Group, SepRow>()
  const lastRow = new Map<Group, SepRow>()
  const rowBoxes = new Map<SepRow, Group[]>()
  const out: SepRow[] = []
  const place = (row: SepRow, groups: Group[]) => {
    out.push(row)
    const boxes = groups.filter(g => g.box)
    if (!boxes.length) return
    rowBoxes.set(row, boxes)
    for (const g of boxes) lastRow.set(g, row)
  }

  for (const r of items) {
    const t = Tabs.byId[r.id]
    if (!t) {
      out.push(r)
      continue
    }
    const up = around.get(t.parentId) ?? NO_GROUPS
    const own = parsed.get(scopeOf(t))?.of.get(t.id) ?? NO_GROUPS
    const all = own.length ? [...up, ...own] : up
    around.set(t.id, all)

    // the head rows of the groups that start here, down to the first folded one
    let shut = hidden.has(t.parentId)
    let counter = hidden.get(t.parentId)
    for (let k = 0; k < own.length; k++) {
      const g = own[k]
      if (g.tab === t && !shut) {
        const row: SepRow = { id: t.id, kind: 'sep', i: g.i, x: lvlOf(t), name: g.head.name }
        row.key = keyOf(g.head)
        if (g.box) row.box = true
        const color = Utils.colorCode(g.head.color)
        if (color) row.color = color
        if (g.head.folded) {
          row.folded = true
          row.count = 0
        }
        headRow.set(g, row)
        place(row, [...up, ...own.slice(0, k + 1)])
      }
      if (g.head.folded && !shut) {
        shut = true
        counter = headRow.get(g)
      }
    }
    if (shut) {
      hidden.set(t.id, counter)
      // a folded branch is not among the rows: its tabs count with it
      const len = t.reactive.folded ? (Tabs.getBranchLen(t.id) ?? 0) : 0
      if (counter) counter.count = (counter.count ?? 0) + 1 + len
      continue
    }
    const row: SepRow = { ...r }
    if (own.some(g => g.tab === t)) row.first = true
    place(row, all)
  }

  for (const [row, groups] of rowBoxes) {
    const ox = row.kind === 'branch' ? 1 : 0
    const ending = groups.filter(g => lastRow.get(g) === row).length
    if (ending) row.ends = ending
    let u = 0
    row.boxes = groups.map((g, k) => {
      const head = headRow.get(g) === row
      const end = lastRow.get(g) === row
      const pos: BoxPos = head ? (end ? 'solo' : 'top') : end ? 'end' : 'mid'
      // the frames that end here end one under the other, the outermost lowest
      const d = ending ? ending - 1 - (end ? u++ : 0) : 0
      const box: SepBox = { x: lvlOf(g.tab) - ox, pos, o: groups.length - 1 - k, d }
      const c = Utils.colorCode(g.head.color)
      if (c) box.c = c
      return box
    })
  }
  return out
}

/** The rows the pinned list draws: separators, pinned tabs and their sections */
export function pinnedRows(pinned: ID[], branches: Record<ID, ID[]>): SepRow[] {
  const rows: SepRow[] = []
  for (const id of pinned) {
    rows.push({ id, kind: 'tab' })
    for (const childId of branches[id] ?? []) rows.push({ id: childId, kind: 'branch' })
  }
  return withSeps(rows, t => (t.pinned ? 0 : 1 + t.lvl))
}

/** The tabs the bar draws for the panel, in order: its own pinned tabs, or all in the top bar */
export function barTabIds(panel: T.TabsPanel): ID[] {
  const inPanel = Settings.state.pinnedTabsPosition === 'panel'
  const pinned = inPanel ? panel.reactive.pinnedTabIds : Tabs.reactive.pinnedIds
  return pinnedRows(pinned, panel.reactive.pinnedBranches)
    .filter(r => r.kind !== 'sep')
    .map(r => r.id)
}

/** The containers that end on this tab, outermost first */
function boxesEndingAt(tab: T.Tab, sibs = siblings(tab)): Group[] {
  if (!tab.sepEnd) return NO_GROUPS
  return parse(sibs).groups.filter(g => g.end === tab)
}

/**
 * A drop right under a row, among the children of parentId: the container end it lands after,
 * when the row is that end or the last row of its branch.
 */
export function boxEndBefore(parentId: ID, rowId: ID): ID {
  let t = Tabs.byId[rowId]
  for (let guard = 64; t && t.parentId !== parentId && guard--;) t = Tabs.byId[t.parentId]
  if (!t?.sepEnd || t.pinned || t.parentId !== parentId) return NOID
  return boxesEndingAt(t).length ? t.id : NOID
}

/** Whether a drop at this tab's lower edge can end a container */
export function endsBox(tab: T.Tab): boolean {
  return boxesEndingAt(tab).length > 0
}

export interface HandOver {
  /** hand over only this kind of mark */
  only?: 'sep' | 'end'
  /** the tab keeps this many of its heads, counted from the outermost */
  keep?: number
}
export interface HandOverOpts {
  /** every tab that goes, when more go than are handled here */
  leaving?: Set<ID>
  /** the tabs leave their siblings: a group that goes whole loses its marks */
  leavesScope?: boolean
  /**
   * with leavesScope, the tabs land together in one place: a container or plain separator that
   * goes whole keeps its marks there, with the groups inside it
   */
  keepWhole?: boolean
  how?: Map<ID, HandOver>
  /** the tabs are closed: undo gives them their marks back */
  closing?: boolean
  /** children of the one tab that goes, which take its place among its siblings */
  heirs?: T.Tab[]
}

/**
 * Tabs leave their groups (closed, pinned, unpinned, moved away). A group that keeps other tabs
 * stays: its head goes to its next tab, its end mark to the one before. A group that leaves
 * whole keeps its marks when it stays among the same siblings, or when it moves to one place
 * (keepWhole), and loses them otherwise.
 */
export function handOverSeps(tabs: T.Tab[], opts: HandOverOpts = {}): void {
  const marked = tabs.filter(t => t.seps || t.sepEnd)
  if (!marked.length) return
  const gone = opts.leaving ?? new Set(tabs.map(t => t.id))
  const handled = new Set(marked)
  const lists = new Map<string, T.Tab[]>()
  for (const tab of marked) {
    const scope = scopeOf(tab)
    if (!lists.has(scope)) lists.set(scope, siblings(tab))
  }
  const edit = new Edit()
  for (const sibs of lists.values()) handOverIn(sibs, handled, gone, opts, edit)
  edit.apply()
}

function handOverIn(
  sibs: T.Tab[],
  handled: Set<T.Tab>,
  gone: Set<ID>,
  opts: HandOverOpts,
  edit: Edit
): void {
  const { how, leavesScope, closing } = opts
  const heirs = opts.heirs?.length ? opts.heirs : undefined
  const boxEnds = new Map<T.Tab, number>()
  const groups = parse(sibs).groups
  // groups that go whole to one place, and every group inside them
  const whole = new Set<Group>()
  if (opts.keepWhole) {
    for (const g of groups) {
      if (g.members.some(t => !gone.has(t.id))) continue
      if (!g.box || g.end || (g.outer && whole.has(g.outer))) whole.add(g)
    }
  }
  for (const g of groups) {
    const stay = g.members.filter(t => !gone.has(t.id))
    const headHow = how?.get(g.tab.id)
    if (handled.has(g.tab) && headHow?.only !== 'end' && g.i >= (headHow?.keep ?? 0)) {
      const next = heirs?.[0] ?? stay[0]
      if (next) {
        edit.drop(g.tab, g.head)
        edit.toFront(next, g.head)
        note(handed, g.tab.id, { token: tokenOf(g.head), to: next.id, closing })
      } else if (leavesScope && !whole.has(g)) edit.drop(g.tab, g.head)
    }
    if (!g.end) continue
    boxEnds.set(g.end, (boxEnds.get(g.end) ?? 0) + 1)
    if (!handled.has(g.end) || how?.get(g.end.id)?.only === 'sep') continue
    const prev = heirs?.[heirs.length - 1] ?? stay[stay.length - 1]
    if (prev) {
      edit.addEnd(g.end, -1)
      edit.addEnd(prev, 1)
      note(endTo, g.end.id, { token: tokenOf(g.head), to: prev.id, closing })
    } else if (leavesScope && !whole.has(g)) edit.addEnd(g.end, -1)
  }
  // an end mark that closes nothing does not go along
  if (!leavesScope) return
  for (const tab of sibs) {
    if (!handled.has(tab) || !tab.sepEnd || how?.get(tab.id)?.only === 'sep') continue
    const stray = tab.sepEnd - (boxEnds.get(tab) ?? 0)
    if (stray > 0) edit.addEnd(tab, -stray)
  }
}

export function handOverSep(tab: T.Tab, opts?: HandOverOpts): void {
  handOverSeps([tab], opts)
}

/** The marks tabs had when they began to close with their parent */
const closingMarks = new Map<ID, T.SepMarks>()

/**
 * Tabs that close with their parent hand their marks on while they are still its children:
 * once the parent is gone they stand among its siblings, in groups that were never theirs.
 */
export function handOverClosing(tabs: T.Tab[]): void {
  const marked = tabs.filter(t => t.seps || t.sepEnd)
  if (!marked.length) return
  for (const t of marked) {
    const was: T.SepMarks = {}
    copyMarks(t, was)
    closingMarks.set(t.id, was)
    if (closingMarks.size > 256) closingMarks.delete(closingMarks.keys().next().value as ID)
  }
  const leaving = new Set(tabs.map(t => t.id))
  handOverSeps(marked, { leaving, leavesScope: true, closing: true })
}

/** A closing tab's marks for the record of closed tabs: as they were before it handed them on */
export function closedMarks(tab: T.Tab, into: T.SepMarks): void {
  const was = closingMarks.get(tab.id)
  closingMarks.delete(tab.id)
  if (was) Object.assign(into, was)
  else copyMarks(tab, into)
}

/** Where a mark went when its tab left its group: undo follows these from tab to tab */
interface Handed {
  token: Token
  to: ID
  /** handed over as the tab closed: what undo takes back */
  closing?: boolean
}
const handed = new Map<ID, Handed[]>()
const endTo = new Map<ID, Handed[]>()
/** A closed tab that came back, by the id it had */
const reborn = new Map<ID, ID>()
/** Marks a tab took back from the record of a closed tab that had got them: `tab:token` */
const tookBack = { heads: new Set<string>(), ends: new Set<string>() }

/** Forget every closed tab: tab ids start over in a list made anew, as in the tests */
export function forgetClosedSeps(): void {
  handed.clear()
  endTo.clear()
  reborn.clear()
  tookBack.heads.clear()
  tookBack.ends.clear()
  closingMarks.clear()
}

function took(set: Set<string>, from: ID, token: Token): void {
  set.add(`${from}:${token.id}`)
  if (set.size > 256) set.delete(set.values().next().value as string)
}

function note(map: Map<ID, Handed[]>, id: ID, value: Handed): void {
  const list = map.get(id)
  if (!list) map.set(id, [value])
  else {
    const at = list.findIndex(h => h.token === value.token)
    if (at === -1) list.push(value)
    else list[at] = value
  }
  if (map.size > 256) map.delete(map.keys().next().value as ID)
}

/**
 * A closed tab came back (undo, reopen). A mark that left with it comes back with it. A mark its
 * group kept is taken back from the tab that holds it now, renamed or folded as it is there; when
 * the group is gone or the tab is not back in its place, the mark stays away.
 */
export function reclaimSep(tab: T.Tab, oldId: ID, marks: T.SepMarks): void {
  reborn.set(oldId, tab.id)
  if (reborn.size > 256) reborn.delete(reborn.keys().next().value as ID)
  const headsWere = (handed.get(oldId) ?? []).filter(h => h.closing)
  const endsWere = (endTo.get(oldId) ?? []).filter(h => h.closing)
  if (!drawsSeps(tab)) return
  const read = readMarks(marks)
  // a record made here holds the tab's own heads, which their tokens know
  const recorded = Array.isArray(marks.seps) ? (marks.seps as T.SepHead[]) : (read.seps ?? [])
  if (!recorded.length && !read.sepEnd) return

  const scope = scopeOf(tab)
  const live = (id: ID) => Tabs.byId[id] ?? Tabs.byId[reborn.get(id) ?? NOID]
  // back in its place: nothing between the two but tabs that came back too. A child that took
  // its place when it closed is under it again.
  const sibs = siblings(tab)
  const back = new Set(reborn.values())
  const near = (a: T.Tab, b: T.Tab) => {
    const i = sibs.indexOf(a)
    const j = sibs.indexOf(b)
    return i !== -1 && j > i && sibs.slice(i + 1, j).every(t => back.has(t.id))
  }
  const edit = new Edit()
  const heads: T.SepHead[] = []
  for (const head of recorded) {
    const token = lineage.get(head)
    // a head this tab had got from a closed tab that came back before it
    if (token && tookBack.heads.delete(`${oldId}:${token.id}`)) continue
    const was = token && headsWere.find(h => h.token === token)
    if (!was) {
      heads.push(head)
      continue
    }
    let to: ID | undefined = was.to
    for (let guard = 64; to !== undefined && guard--;) {
      const holder = live(to)
      const held = holder?.seps?.find(h => lineage.get(h) === token)
      if (holder && held) {
        if (holder.parentId === tab.id || (scopeOf(holder) === scope && near(tab, holder))) {
          edit.drop(holder, held)
          heads.push(held)
        }
        break
      }
      const next: ID | undefined = handed.get(to)?.find(h => h.token === token)?.to
      // the tab that got it closed too, and is not back
      if (next === undefined && !holder) {
        heads.push(head)
        took(tookBack.heads, to, was.token)
      }
      to = next
    }
  }

  let ends = Math.max(0, (read.sepEnd ?? 0) - endsWere.length)
  // ends this tab had got from closed tabs that came back before it
  for (const key of [...tookBack.ends]) {
    if (!key.startsWith(`${oldId}:`)) continue
    tookBack.ends.delete(key)
    if (ends > 0) ends--
  }
  // ends taken back from a child: among the children an end of a container around the tab
  // closes nothing, so only the count says it is there
  const fromChild = new Map<T.Tab, number>()
  for (const was of endsWere) {
    let to: ID | undefined = was.to
    for (let guard = 64; to !== undefined && guard--;) {
      const holder = live(to)
      const under = holder?.parentId === tab.id
      const n = (holder && fromChild.get(holder)) ?? 0
      const holds = under
        ? (holder.sepEnd ?? 0) > n
        : !!holder && boxesEndingAt(holder).some(g => lineage.get(g.head) === was.token)
      if (holder && holds) {
        if (under) fromChild.set(holder, n + 1)
        if (under || (scopeOf(holder) === scope && near(holder, tab))) {
          edit.addEnd(holder, -1)
          ends++
        }
        break
      }
      const next: ID | undefined = endTo.get(to)?.find(h => h.token === was.token)?.to
      if (next === undefined && !holder) {
        ends++
        took(tookBack.ends, to, was.token)
      }
      to = next
    }
  }
  edit.apply()
  setMarks(tab, heads, ends)
  // the browser made it active before it was back in its groups
  if (tab.active) showSepGroupOf(tab)
}

/**
 * A plain separator right above the tab, inside the containers that start on it; with a place,
 * above that one of its heads.
 */
export function addSep(tab: T.Tab, at?: number): void {
  if (!drawsSeps(tab) || !canAddSep(tab, at)) return
  settleKinds(siblings(tab))
  const heads = [...(tab.seps ?? [])]
  const i = Math.min(at ?? heads.length, heads.length)
  heads.splice(i, 0, { name: '', box: false })
  setSeps(tab, heads)
  if (Settings.state.tabsSepsNameOnCreate) editSep(tab, i)
}

/** Two plain separators in a row on one tab would leave the upper one no tabs */
export function canAddSep(tab: T.Tab, at?: number): boolean {
  if (!tab.seps) return true
  const groups = parse(siblings(tab)).groups.filter(g => g.tab === tab)
  const i = Math.min(at ?? groups.length, groups.length)
  const plain = (k: number) => !!groups[k] && !groups[k].box
  return !plain(i) && !plain(i - 1)
}

/** The tabs stay, the group goes: its head and, for a container, its end mark */
export function removeSep(tab: T.Tab, i: number): void {
  const sibs = siblings(tab)
  // a head without a kind could change it once this one is gone
  if (tab.seps?.[i]) settleKinds(sibs)
  const head = tab.seps?.[i]
  if (!head) return
  const g = parse(sibs).groups.find(g => g.head === head)
  const edit = new Edit()
  edit.drop(tab, head)
  if (g?.end) edit.addEnd(g.end, -1)
  edit.apply()
}

function setHead(tab: T.Tab, i: number, patch: Partial<T.SepHead>): void {
  const was = tab.seps?.[i]
  if (!tab.seps || !was) return
  const head: T.SepHead = { name: patch.name ?? was.name }
  if ('folded' in patch ? patch.folded : was.folded) head.folded = true
  if (was.box !== undefined) head.box = was.box
  const color = 'color' in patch ? patch.color : was.color
  if (color) head.color = color
  if ('unload' in patch ? patch.unload : was.unload) head.unload = true
  setSeps(
    tab,
    tab.seps.map((h, k) => (k === i ? head : h))
  )
}

export function renameSep(tab: T.Tab, i: number, name: string): void {
  const head = tab.seps?.[i]
  name = name.slice(0, SEP_NAME_MAX)
  setHead(tab, i, { name })
  const token = head && lineage.get(head)
  if (!token || !twins.includes(token)) return
  const others = twins.filter(t => t !== token)
  twins = []
  for (const t of Tabs.list) {
    const k = t.seps?.findIndex(h => !h.name && others.includes(lineage.get(h) as Token)) ?? -1
    if (k !== -1) setHead(t, k, { name })
  }
}

export function foldSep(tab: T.Tab, i: number, folded: boolean): void {
  if (!tab.seps?.[i] || !!tab.seps[i].folded === folded) return
  setHead(tab, i, { folded })
  // the tab that follows the active one when it closes is not one the fold hides
  Tabs.updateSuccessionDebounced(0)
}

/** The tabs in the group of one of a tab's heads, in list order: what a drag of its row moves */
export function sepGroupTabs(tab: T.Tab, i: number): T.Tab[] {
  const head = tab.seps?.[i]
  if (!head) return []
  return parse(siblings(tab)).groups.find(g => g.head === head)?.members ?? []
}

/** The tabs a selection puts in a container: the topmost ones, in list order */
export function boxTabs(ids: ID[]): T.Tab[] {
  const sel = new Set(ids)
  const tabs: T.Tab[] = []
  for (const id of sel) {
    const tab = Tabs.byId[id]
    if (!tab || Tabs.findAncestor(tab, t => sel.has(t.id))) continue
    if (drawsSeps(tab)) tabs.push(tab)
  }
  return tabs.sort((a, b) => a.index - b.index)
}

/** A tab and the tabs above it in the tree, from the top: a pinned head stands above its section */
function chainOf(tab: T.Tab): T.Tab[] {
  const chain = [tab]
  for (let p = Tabs.byId[tab.parentId], guard = 64; p && guard--; p = Tabs.byId[p.parentId]) {
    chain.unshift(p)
  }
  return chain
}

/**
 * What a selection frames: the tabs themselves when they are siblings; otherwise the smallest
 * run of sibling rows that holds them all, so nothing moves and no tab leaves its branch.
 * target: the row the menu opened on; with rows of the pinned bar and of the panel selected,
 * only the rows of its list count.
 */
export function boxUnits(ids: ID[], target?: T.Tab): { units: T.Tab[]; siblings: boolean } {
  let tabs = boxTabs(ids)
  const anchor = target ?? tabs[0]
  if (anchor) tabs = tabs.filter(t => sameList(t, anchor))
  if (!tabs.length) return { units: [], siblings: true }
  const scope = scopeOf(tabs[0])
  if (tabs.every(t => scopeOf(t) === scope)) return { units: tabs, siblings: true }

  const chains = tabs.map(chainOf)
  let d = 0
  while (chains.every(c => c.length > d + 1 && c[d] === chains[0][d])) d++
  const tops = [...new Set(chains.map(c => c[d]))].filter(drawsSeps)
  const top = tops[0]
  if (!top) return { units: [], siblings: false }
  const sibs = siblings(top)
  const at = tops.map(t => sibs.indexOf(t)).filter(k => k !== -1)
  if (at.length !== tops.length) return { units: [], siblings: false }
  return { units: sibs.slice(Math.min(...at), Math.max(...at) + 1), siblings: false }
}

/** Whether two tabs are drawn in one list: the pinned bar or the panel */
function sameList(a: T.Tab, b: T.Tab): boolean {
  if (inBar(a) !== inBar(b)) return false
  return a.panelId === b.panelId || (inBar(a) && Settings.state.pinnedTabsPosition !== 'panel')
}

/**
 * A new container around the siblings f..l. Groups that hold all of them stay around it, groups
 * inside them stay inside it. A group it would cut through lets go of the tabs in the new one.
 */
function boxRun(sibs: T.Tab[], f: number, l: number): number {
  settleKinds(sibs)
  const at = new Map<T.Tab, number>(sibs.map((t, k) => [t, k]))
  const edit = new Edit()
  let pos = 0
  for (const g of parse(sibs).groups) {
    const last = lastOf(g)
    const s = at.get(g.tab) ?? -1
    const e = last ? (at.get(last) ?? -1) : -1
    if (s === f) {
      // around the new one: it goes after this head
      if (g.box ? e > l : e >= l) pos = g.i + 1
    } else if (g.box && s > f && s <= l && e > l) {
      edit.drop(g.tab, g.head)
      edit.toFront(sibs[l + 1], g.head)
    } else if (g.end && s < f && e >= f && e < l) {
      edit.addEnd(g.end, -1)
      edit.addEnd(sibs[f - 1], 1)
    }
  }
  edit.headsOf(sibs[f]).splice(pos, 0, { name: '', box: true })
  edit.addEnd(sibs[l], 1)
  edit.apply()
  return pos
}

/**
 * Put the selected tabs in a new container. Siblings that are apart move together under the
 * first one. Tabs of several branches are framed with their branches, where they are. Rows of
 * the pinned bar and of the panel get a container in each list, that of the target first.
 */
export async function boxSelected(ids: ID[], targetId?: ID): Promise<void> {
  const picked = [...ids, ...Selection.rangePinned()]
  const target = Tabs.byId[targetId ?? NOID]
  const lead = target ?? boxTabs(picked)[0]
  const other = lead && boxTabs(picked).find(t => !sameList(t, lead))
  const made: [ID, Token][] = []
  for (const anchor of other ? [lead, other] : [target]) {
    const head = await boxList(picked, anchor)
    if (head) made.push(head)
  }
  Selection.resetSelection()
  twins = made.length > 1 ? made.map(([, token]) => token) : []
  const [id, token] = made[0] ?? []
  const tab = Tabs.byId[id ?? NOID]
  const i = tab?.seps?.findIndex(h => lineage.get(h) === token) ?? -1
  if (tab && i !== -1 && Settings.state.tabsSepsNameOnCreate) editSep(tab, i)
}

/** A new container around the picked rows of the anchor's list: its tab and its head's token */
async function boxList(picked: ID[], anchor?: T.Tab): Promise<[ID, Token] | undefined> {
  const { units, siblings: areSiblings } = boxUnits(picked, anchor)
  const first = units[0]
  if (!first) return

  let sibs = siblings(first)
  const apart =
    areSiblings && units.some((t, i) => i > 0 && sibs[sibs.indexOf(t) - 1] !== units[i - 1])
  if (apart) {
    const moving = units.slice(1)
    handOverSeps(moving, { leaving: new Set(moving.map(t => t.id)) })
    // the first one stays; the others go below its branch, each with its own
    const after = first.pinned ? 0 : (Tabs.getBranchLen(first.id) ?? 0)
    await Tabs.move(
      moveItems(moving),
      {},
      {
        index: first.index + after + 1,
        parentId: first.pinned ? NOID : first.parentId,
        panelId: first.panelId,
        pinned: first.pinned,
        sepsDone: true,
      }
    )
    sibs = siblings(first)
  }
  const head = Tabs.byId[first.id]
  const last = Tabs.byId[units[units.length - 1].id]
  const f = head ? sibs.indexOf(head) : -1
  const l = last ? sibs.indexOf(last) : -1
  if (!head || f === -1 || l < f) {
    Logs.warn('Tabs.boxSelected: tabs are gone')
    return
  }
  const i = boxRun(sibs, f, l)
  const made = head.seps?.[i]
  if (made) return [head.id, tokenOf(made)]
}

/**
 * Items for a move of these siblings: a tab takes its branch along. A pinned tab goes alone,
 * or its section would be pinned with it.
 */
function moveItems(tabs: T.Tab[]): T.ItemInfo[] {
  const ids: ID[] = []
  for (const t of tabs) {
    ids.push(t.id)
    if (!t.pinned) for (const c of Tabs.getBranch(t, false)) ids.push(c.id)
  }
  const items = Tabs.getTabsInfo(ids)
  return tabs[0]?.pinned ? items.filter(i => Tabs.byId[i.id]?.pinned) : items
}

function innerBox(groups: Group[] | undefined): Group | undefined {
  if (!groups) return
  for (let k = groups.length - 1; k >= 0; k--) if (groups[k].box) return groups[k]
}

/** The selected tabs that can leave their container: those right inside the first one's */
export function outTabs(ids: ID[]): T.Tab[] {
  const tabs = boxTabs(ids)
  const first = tabs[0]
  if (!first) return []
  const { of } = parse(siblings(first))
  const box = innerBox(of.get(first.id))
  if (!box) return []
  return tabs.filter(t => innerBox(of.get(t.id)) === box)
}

/**
 * Take the selected tabs out of their container, into what is around it. Tabs at its start or
 * end stay where they are and the container shrinks. Tabs from its middle move below it.
 */
export async function takeOut(ids: ID[]): Promise<void> {
  const tabs = outTabs(ids)
  const first = tabs[0]
  if (!first) return
  const sibs = siblings(first)
  settleKinds(sibs)
  const box = innerBox(parse(sibs).of.get(first.id))
  const end = box?.end
  if (!box || !end) return
  const out = new Set(tabs)
  const stay = box.members.filter(t => !out.has(t))
  const anchor = stay[stay.length - 1]
  const edit = new Edit()
  if (!anchor) {
    edit.drop(box.tab, box.head)
    edit.addEnd(end, -1)
    edit.apply()
  } else if (box.members.slice(0, tabs.length).every(t => out.has(t))) {
    edit.drop(box.tab, box.head)
    edit.toFront(stay[0], box.head)
    // a separator in it that starts on these tabs and holds tabs that stay goes with the head
    for (const g of parse(sibs).groups) {
      if (g.box || !out.has(g.tab) || !box.members.includes(g.tab)) continue
      if (g.tab === box.tab && g.i < box.i) continue
      if (!g.members.some(t => !out.has(t))) continue
      edit.drop(g.tab, g.head)
      edit.toFront(stay[0], g.head)
    }
    edit.apply()
  } else if (box.members.slice(-tabs.length).every(t => out.has(t))) {
    edit.addEnd(end, -1)
    edit.addEnd(anchor, 1)
    edit.apply()
  } else {
    const token = tokenOf(box.head)
    handOverSeps(tabs, { leaving: new Set(tabs.map(t => t.id)) })
    // the containers around it that end on the same tab keep the tabs
    const around = boxesEndingAt(anchor).findIndex(g => lineage.get(g.head) === token)
    const items = moveItems(tabs)
    const after = anchor.pinned ? 0 : (Tabs.getBranchLen(anchor.id) ?? 0)
    await Tabs.move(
      items,
      {},
      {
        index: anchor.index + after + 1,
        parentId: anchor.pinned ? NOID : anchor.parentId,
        panelId: anchor.panelId,
        pinned: anchor.pinned,
        sepsDone: true,
      }
    )
    const last = Tabs.byId[tabs[tabs.length - 1].id]
    if (around > 0 && last && Tabs.byId[anchor.id] === anchor) takeEnds(last, anchor, around)
  }
  Selection.resetSelection()
}

/**
 * Tabs that go first in a group take its head: the heads of holder, from the outermost down to
 * upTo (all of them without it), move to the first of the tabs.
 */
export function takeHeads(first: T.Tab, holder: T.Tab, upTo?: T.SepHead): void {
  if (first === holder || !holder.seps?.length) return
  let n = holder.seps.length
  if (upTo) {
    const token = lineage.get(upTo)
    const at = holder.seps.findIndex(h => h === upTo || (!!token && lineage.get(h) === token))
    if (at === -1) return
    n = at + 1
  }
  const edit = new Edit()
  for (const head of holder.seps.slice(0, n)) {
    edit.drop(holder, head)
    edit.toFront(first, head)
  }
  edit.apply()
}

/**
 * Tabs that go last in a container take its end mark: of the containers that end on ender, the
 * outermost count (all of them without it) end on the last of the tabs.
 */
export function takeEnds(last: T.Tab, ender: T.Tab, count?: number): void {
  if (last === ender) return
  const n = Math.min(count ?? SEP_DEPTH_MAX, boxesEndingAt(ender).length)
  if (n <= 0) return
  const edit = new Edit()
  edit.addEnd(ender, -n)
  edit.addEnd(last, n)
  edit.apply()
}

/** A duplicate that lands right after the last tab of containers ends them in its place */
export function endAfter(tab: T.Tab, origId: ID): void {
  const orig = Tabs.byId[origId]
  if (!orig?.sepEnd || Tabs.byId[tab.id] !== tab || scopeOf(orig) !== scopeOf(tab)) return
  const sibs = siblings(tab)
  if (sibs[sibs.indexOf(tab) - 1] === orig) takeEnds(tab, orig)
}

/**
 * What a tab shares with tabs that do not go with it: its innermost such head, and how many
 * such containers it ends.
 */
export function sharedMarks(tab: T.Tab, leaving: Set<ID>): { head?: T.SepHead; ends: number } {
  if (!tab.seps && !tab.sepEnd) return { ends: 0 }
  let head: T.SepHead | undefined
  let ends = 0
  for (const g of parse(siblings(tab)).groups) {
    if (!g.members.some(t => !leaving.has(t.id))) continue
    if (g.tab === tab) head = g.head
    if (g.end === tab) ends++
  }
  return { head, ends }
}

/** Tabs that move among their siblings by a command, not by a drop that aims */
export interface MoveNote {
  /** the groups each tab was in with tabs that stay */
  was: Map<T.Tab, Set<Token>>
}

/** Before such a move: the tabs leave their groups */
export function beforeMove(tabs: T.Tab[], leaving: Set<ID>): MoveNote | undefined {
  if (!tabs.length) return
  const was = new Map<T.Tab, Set<Token>>()
  for (const some of byScope(tabs).values()) {
    const sibs = siblings(some[0])
    if (!sibs.some(t => t.seps)) continue
    const { of } = parse(sibs)
    for (const t of some) {
      const shared = (of.get(t.id) ?? NO_GROUPS).filter(g =>
        g.members.some(m => !leaving.has(m.id))
      )
      was.set(t, new Set(shared.map(g => tokenOf(g.head))))
    }
  }
  if (!was.size) return
  handOverSeps(tabs, { leaving })
  return { was }
}

/** After it: tabs that land at the edge of a group they were in stay in it */
export function afterMove(move: MoveNote | undefined): void {
  if (!move) return
  const tabs = [...move.was.keys()].filter(t => Tabs.byId[t.id] === t)
  tabs.sort((a, b) => a.index - b.index)
  const first = tabs[0]
  const last = tabs[tabs.length - 1]
  if (!first || scopeOf(first) !== scopeOf(last)) return
  const sibs = siblings(first)
  const prev = sibs[sibs.indexOf(first) - 1]
  const next = sibs[sibs.indexOf(last) + 1]
  const mineFirst = move.was.get(first)
  const mineLast = move.was.get(last)
  if (next?.seps && mineFirst?.size) {
    let upTo: T.SepHead | undefined
    for (const h of next.seps) if (mineFirst.has(lineage.get(h) as Token)) upTo = h
    if (upTo) takeHeads(first, next, upTo)
  }
  if (prev?.sepEnd && mineLast?.size) {
    const n = boxesEndingAt(prev, sibs).filter(g => mineLast.has(tokenOf(g.head))).length
    if (n) takeEnds(last, prev, n)
  }
}

/**
 * Tabs get new parents where they are (indent, outdent, flatten). Their marks stay with the
 * groups they leave. A tab that is now right below its old parent stays in the containers that
 * tab ended. With keepWhole, a container whose tabs all get the same new parent keeps its marks.
 */
export function reparent(tabs: T.Tab[], change: () => void, keepWhole = false): void {
  const was = new Map<T.Tab, { parentId: ID; sibs: T.Tab[] }>()
  const lists = new Map<string, T.Tab[]>()
  for (const t of tabs) {
    const scope = scopeOf(t)
    let sibs = lists.get(scope)
    if (!sibs) lists.set(scope, (sibs = siblings(t)))
    was.set(t, { parentId: t.parentId, sibs })
  }
  change()
  const moved = tabs.filter(t => Tabs.byId[t.id] === t && t.parentId !== was.get(t)?.parentId)
  if (!moved.length || !Tabs.list.some(t => t.seps || t.sepEnd)) return
  moved.sort((a, b) => a.index - b.index)

  const gone = new Set(moved.map(t => t.id))
  const handled = new Set(moved)
  const edit = new Edit()
  const old = new Set(moved.map(t => was.get(t)?.sibs))
  for (const sibs of old) {
    if (sibs) handOverIn(sibs, handled, gone, { leavesScope: true, keepWhole }, edit)
  }
  edit.apply()

  const took = new Set<ID>()
  for (const t of moved) {
    const sibs = siblings(t)
    const prev = sibs[sibs.indexOf(t) - 1]
    if (!prev || !(prev.id === was.get(t)?.parentId || took.has(prev.id))) continue
    took.add(t.id)
    takeEnds(t, prev)
  }
  for (const panelId of new Set(moved.map(t => t.panelId))) Sidebar.recalcVisibleTabs(panelId)
}

/** The groups of some sibling lists, by their tabs: to put them back after a sort */
export interface GroupsSnap {
  lists: { tab: T.Tab; groups: { head: T.SepHead; box: boolean; ids: ID[]; outer: number }[] }[]
}

export function snapGroups(tabs: T.Tab[]): GroupsSnap | undefined {
  const lists: GroupsSnap['lists'] = []
  for (const some of byScope(tabs).values()) {
    const sibs = siblings(some[0])
    if (!sibs.some(t => t.seps)) continue
    settleKinds(sibs)
    const { groups } = parse(sibs)
    lists.push({
      tab: some[0],
      groups: groups.map(g => ({
        head: g.head,
        box: g.box,
        ids: g.members.map(t => t.id),
        outer: g.outer ? groups.indexOf(g.outer) : -1,
      })),
    })
  }
  return lists.length ? { lists } : undefined
}

/**
 * The siblings are in a new order. Each group keeps the tabs that are still together, from its
 * first one, inside what is left of the group around it.
 */
export function reseatGroups(snap: GroupsSnap | undefined): void {
  for (const list of snap?.lists ?? []) {
    if (Tabs.byId[list.tab.id] !== list.tab) continue
    const sibs = siblings(list.tab)
    const pos = new Map<ID, number>(sibs.map((t, k) => [t.id, k]))
    const heads = new Map<T.Tab, T.SepHead[]>()
    const ends = new Map<T.Tab, number>()
    const runs: ([number, number] | undefined)[] = []
    for (const g of list.groups) {
      const outer = g.outer === -1 ? undefined : runs[g.outer]
      runs.push(undefined)
      if (g.outer !== -1 && !outer) continue
      const at: number[] = []
      for (const id of g.ids) {
        const k = pos.get(id)
        if (k !== undefined && (!outer || (k >= outer[0] && k <= outer[1]))) at.push(k)
      }
      if (!at.length) continue
      at.sort((a, b) => a - b)
      let e = 0
      while (e + 1 < at.length && at[e + 1] === at[e] + 1) e++
      runs[runs.length - 1] = [at[0], at[e]]
      const first = sibs[at[0]]
      const own = heads.get(first)
      if (own) own.push(g.head)
      else heads.set(first, [g.head])
      if (g.box) ends.set(sibs[at[e]], (ends.get(sibs[at[e]]) ?? 0) + 1)
    }
    for (const t of sibs) setMarks(t, heads.get(t), ends.get(t) ?? 0)
  }
}

/**
 * Containers and plain separators (un)pinned whole by Sidebery's Pin and Unpin. The browser
 * (un)pins their tabs one at a time and each one hands its marks on, so their marks wait here
 * until the last tab is done.
 */
type Lifted = { ids: ID[]; pinned: boolean; marks: Map<ID, { heads: T.SepHead[]; ends: number }> }
let lifted: Lifted[] = []
export function liftWhole(tabs: T.Tab[], pinned: boolean): void {
  tabs = tabs.filter(t => t.pinned !== pinned)
  const ids = new Set(tabs.map(t => t.id))
  const marks = new Map<ID, { heads: T.SepHead[]; ends: number }>()
  const done = new Set<string>()
  for (const tab of tabs) {
    const scope = scopeOf(tab)
    if (!drawsSeps(tab) || done.has(scope)) continue
    done.add(scope)
    const whole = new Set<Group>()
    for (const g of parse(siblings(tab)).groups) {
      if (!g.members.every(t => ids.has(t.id))) continue
      if (!g.box || g.end || (g.outer && whole.has(g.outer))) whole.add(g)
    }
    // a group inside a whole one is whole too: its heads close each tab's list of heads
    for (const g of whole) {
      const m = marks.get(g.tab.id) ?? { heads: [], ends: 0 }
      m.heads.push(g.head)
      marks.set(g.tab.id, m)
      if (g.box && g.end) {
        const e = marks.get(g.end.id) ?? { heads: [], ends: 0 }
        e.ends++
        marks.set(g.end.id, e)
      }
    }
  }
  if (!marks.size) return
  for (const [id, m] of marks) {
    const t = Tabs.byId[id] as T.Tab
    const keep = (t.seps ?? []).filter(h => !m.heads.includes(h))
    m.heads = (t.seps ?? []).filter(h => m.heads.includes(h))
    setMarks(t, keep, (t.sepEnd ?? 0) - m.ends)
  }
  lifted.push({ ids: [...ids], pinned, marks })
}

/**
 * The lifted marks go back on their tabs once all of them are (un)pinned. A failed (un)pin puts
 * them back if no tab moved yet, and drops them if the container is split between the lists.
 */
function putBack(id: ID, failed = false): void {
  const set = lifted.find(l => l.ids.includes(id))
  if (!set) return
  const moved = set.ids.map(i => (Tabs.byId[i]?.pinned ?? set.pinned) === set.pinned)
  if (!failed && moved.includes(false)) return
  lifted = lifted.filter(l => l !== set)
  if (failed && moved.includes(true)) return
  for (const [tid, m] of set.marks) {
    const t = Tabs.byId[tid]
    if (!t || !drawsSeps(t)) continue
    setMarks(t, [...(t.seps ?? []), ...m.heads], (t.sepEnd ?? 0) + m.ends)
  }
}
export function pinFailed(id: ID): void {
  putBack(id, true)
}
/** A tab's pin state changed and Sidebery placed it */
export function pinChanged(tab: T.Tab): void {
  putBack(tab.id)
}

/** Tabs pinned by Sidebery's own commands: their group opens once the browser has pinned them */
const openOnPin = new Set<ID>()
export function openGroupOnPin(id: ID): void {
  openOnPin.add(id)
}

/**
 * A tab pinned by a Sidebery command lands at the end and opens the last group. A pin made
 * elsewhere (Tab Mirror, undo) is often moved on at once, so it opens nothing.
 */
export function pinnedBySidebery(tab: T.Tab): void {
  if (openOnPin.delete(tab.id)) showSepGroupOf(tab)
}

/**
 * A tab activated inside folded groups opens them, its parents' groups too. Every group that
 * opens by itself goes through here: activation and Sidebery's own Pin. A drop or a move into a
 * folded group leaves it folded.
 */
export function showSepGroupOf(tab: T.Tab): void {
  if (!Settings.state.tabsSepsAutoExpand) return
  if (!Tabs.list.some(t => t.seps?.some(h => h.folded))) return
  for (let t: T.Tab | undefined = tab, guard = 64; t && guard--; t = Tabs.byId[t.parentId]) {
    for (const g of parse(siblings(t)).of.get(t.id) ?? NO_GROUPS) {
      if (g.head.folded) foldSep(g.tab, g.i, false)
    }
  }
}

/** Whether a folded group hides the tab, its parents' groups too, in a list that draws them */
export function hiddenBySep(tab: T.Tab): boolean {
  if (!Tabs.list.some(t => t.seps?.some(h => h.folded))) return false
  for (let t: T.Tab | undefined = tab, guard = 64; t && guard--; t = Tabs.byId[t.parentId]) {
    if (!drawsSeps(t)) continue
    for (const g of parse(siblings(t)).of.get(t.id) ?? NO_GROUPS) if (g.head.folded) return true
  }
  return false
}

/**
 * Whether a middle click takes the tab as a pinned one: a plain pinned tab, and with the option
 * every row in a container of the pinned list, section heads and their tabs too.
 */
export function middleAsPinned(tab: T.Tab): boolean {
  if (tab.pinned && !Sidebar.isSectionHead(tab)) return true
  if (!Settings.state.pinnedBoxMiddleClick || !inBar(tab)) return false
  // there is nothing to unpin
  if (!tab.pinned && Settings.state.tabPinnedMiddleClick === 'unpin') return false
  for (let t: T.Tab | undefined = tab, guard = 64; t && guard--; t = Tabs.byId[t.parentId]) {
    if (
      parse(siblings(t))
        .of.get(t.id)
        ?.some(g => g.box)
    )
      return true
  }
  return false
}

export type MiddleAction =
  | T.SettingsState['tabMiddleClick']
  | T.SettingsState['tabPinnedMiddleClick']
  | T.SettingsState['tabMiddleClickCtrl']

/** What a middle click does to the tab; a modifier set to "none" changes nothing */
export function middleAction(tab: T.Tab, e?: MouseEvent): MiddleAction {
  const { tabMiddleClickCtrl, tabMiddleClickShift } = Settings.state
  if (e?.ctrlKey && tabMiddleClickCtrl !== 'none') return tabMiddleClickCtrl
  if (e?.shiftKey && tabMiddleClickShift !== 'none') return tabMiddleClickShift
  return middleAsPinned(tab) ? Settings.state.tabPinnedMiddleClick : Settings.state.tabMiddleClick
}

// Unloading folded groups
// ---

export function setSepUnload(tab: T.Tab, i: number, unload: boolean): void {
  setHead(tab, i, { unload })
}

/** When a folded group was first seen. A head that folds, opens or is renamed is a new object */
const foldedSince = new WeakMap<T.SepHead, number>()

/**
 * Unloads the tabs of the folded groups that ask for it, once the group was folded and the tab
 * unused for the delay. Runs on a timer: folds also come from saved data and other extensions.
 */
export function unloadFoldedSeps(): void {
  if (!Tabs.list.some(t => t.seps?.some(h => h.unload && h.folded))) return
  const now = Date.now()
  const before = now - Settings.state.tabsSepsUnloadDelay * 60_000
  const ids = new Set<ID>()
  for (const sibs of byScope(Tabs.list).values()) {
    if (!drawsSeps(sibs[0])) continue
    for (const { head, members } of parse(sibs).groups) {
      if (!head.unload || !head.folded) continue
      const since = foldedSince.get(head) ?? now
      foldedSince.set(head, since)
      if (since > before) continue
      for (const t of members.flatMap(withBranch)) {
        if (t.active || t.discarded || t.audible) continue
        if ((t.lastActivity ?? t.lastAccessed) > before) continue
        if (t.pinned && Settings.state.pinnedNoUnload) continue
        ids.add(t.id)
      }
    }
  }
  if (!ids.size) return
  browser.tabs.discard([...ids]).catch(err => {
    Logs.err('Tabs.unloadFoldedSeps: Cannot discard:', err)
  })
}

// Group colors
// ---

/** A color a head can hold: a color name or #rrggbb; 'toolbar' is no color */
export function sepColorOk(color: unknown): color is string {
  return typeof color === 'string' && color !== 'toolbar' && !!Utils.colorCode(color)
}

/** A tab and the tabs under it in the tree; a pinned tab's section too */
function withBranch(root: T.Tab): T.Tab[] {
  if (!root.isParent) return [root]
  return Tabs.list.filter(t => t === root || Tabs.findAncestor(t, a => a === root))
}

/**
 * A group's color. Its tabs, with their branches, that have no color or the group's old one
 * take the new one. 'toolbar' takes the group's color away and leaves the tabs as they are.
 */
export function colorSep(tab: T.Tab, i: number, color: string): void {
  const head = tab.seps?.[i]
  if (!head) return
  const next = sepColorOk(color) ? color : undefined
  const old = head.color
  if (next === old) return
  const members = sepGroupTabs(tab, i)
  setHead(tab, i, { color: next })
  if (!next || !Settings.state.tabsSepsColor) return
  const ids: ID[] = []
  for (const m of members) {
    for (const t of withBranch(m)) {
      if (!t.customColor || t.customColor === old) ids.push(t.id)
    }
  }
  if (ids.length) Tabs.setCustomColor(ids, next)
}

/** Opens the system color picker for a group's color */
export function pickSepColor(tab: T.Tab, i: number): void {
  const key = tab.seps?.[i] && keyOf(tab.seps[i])
  Utils.pickColor(tab.seps?.[i]?.color, color => {
    // the head may be on another tab by the time a color is picked
    for (const t of Tabs.list) {
      const k = t.seps?.findIndex(h => keyOf(h) === key) ?? -1
      if (k !== -1) return colorSep(t, k, color)
    }
  })
}

/** The groups tabs are in before a move: the tokens of their heads */
export type GroupsNote = Map<T.Tab, Set<object>>

export function noteGroups(tabs: Iterable<T.Tab>): GroupsNote | undefined {
  if (!Settings.state.tabsSepsColor) return
  const all = [...tabs]
  const ids = new Set(all.map(t => t.id))
  const tops = all.filter(t => !ids.has(t.parentId))
  if (!tops.length) return
  const note: GroupsNote = new Map()
  for (const some of byScope(tops).values()) {
    const sibs = siblings(some[0])
    const of = sibs.some(t => t.seps) ? parse(sibs).of : undefined
    for (const t of some) {
      note.set(t, new Set((of?.get(t.id) ?? NO_GROUPS).map(g => tokenOf(g.head))))
    }
  }
  return note
}

/**
 * After a move made in the sidebar: a tab that is now in a group it was not in takes the color
 * of the innermost such group that has one, with its branch. Moves from other extensions,
 * restores and undo do not come here.
 */
export function colorJoined(note: GroupsNote | undefined): void {
  if (!note || !Settings.state.tabsSepsColor) return
  const parsed = new Map<string, Parsed>()
  const byColor = new Map<string, ID[]>()
  for (const [t, was] of note) {
    if (Tabs.byId[t.id] !== t) continue
    const scope = scopeOf(t)
    let p = parsed.get(scope)
    if (!p) parsed.set(scope, (p = parse(siblings(t))))
    const groups = p.of.get(t.id) ?? NO_GROUPS
    let color: string | undefined
    // a group the tab was in already, and the ones around it, give no color
    for (let k = groups.length - 1; k >= 0 && !was.has(tokenOf(groups[k].head)); k--) {
      color = groups[k].head.color
      if (color) break
    }
    if (!color) continue
    const ids = byColor.get(color) ?? []
    for (const b of withBranch(t)) if (b.customColor !== color) ids.push(b.id)
    byColor.set(color, ids)
  }
  for (const [color, ids] of byColor) if (ids.length) Tabs.setCustomColor(ids, color)
}

// Sorting into groups
// ---

/** A tab's site: its host without www. */
function siteOf(tab: T.Tab): string {
  if (!/^https?:\/\//.test(tab.url)) return ''
  return Utils.getHostname(tab.url)
    .replace(/^www\./, '')
    .toLowerCase()
}

const SHORT_SLD = new Set(['co', 'com', 'net', 'org', 'gov', 'edu', 'ac'])

/** A site's domain: example.com for docs.example.com, example.co.uk for a.example.co.uk */
function domainOf(site: string): string {
  if (!site || /^[\d.]+(:\d+)?$/.test(site) || site.includes('[')) return site
  const parts = site.replace(/:\d+$/, '').split('.')
  if (parts.length <= 2) return parts.join('.')
  const short = parts[parts.length - 1].length === 2 && SHORT_SLD.has(parts[parts.length - 2])
  return parts.slice(short ? -3 : -2).join('.')
}

/** The tabs that lie in a group, in any list */
function groupedIds(): Set<ID> {
  const ids = new Set<ID>()
  for (const sibs of byScope(Tabs.list).values()) {
    if (!sibs.some(t => t.seps)) continue
    for (const [id, groups] of parse(sibs).of) if (groups.length) ids.add(id)
  }
  return ids
}

type Counts = Map<string, Map<T.Tab, number>>

function count(map: Counts, key: string, home: T.Tab): void {
  let homes = map.get(key)
  if (!homes) map.set(key, (homes = new Map()))
  homes.set(home, (homes.get(home) ?? 0) + 1)
}

/** The home that holds most tabs of a site, those of the site itself first; none on a tie */
function bestHome(homes: Map<T.Tab, number> | undefined, own: (home: T.Tab) => boolean) {
  if (!homes) return
  let list = [...homes.keys()]
  const owners = list.filter(own)
  if (owners.length) list = owners
  let best: T.Tab | undefined
  let most = 0
  let tie = false
  for (const home of list) {
    const n = homes.get(home) ?? 0
    if (n > most) [best, most, tie] = [home, n, false]
    else if (n === most) tie = true
  }
  return tie ? undefined : best
}

/**
 * Where sorting puts the tabs: each tab in a group is a home for the sites in its branch. A
 * top-level tab of a panel, in no group, goes under the home that holds its site, else its
 * domain. A site in two homes alike stays where it is.
 */
export function sortPlan(ids: Iterable<ID>): Map<T.Tab, T.Tab[]> {
  const plan = new Map<T.Tab, T.Tab[]>()
  if (!Settings.state.tabsTree) return plan
  const grouped = groupedIds()
  const loose: T.Tab[] = []
  for (const id of ids) {
    const t = Tabs.byId[id]
    if (!t || t.pinned || t.parentId !== NOID || grouped.has(t.id) || !siteOf(t)) continue
    loose.push(t)
  }
  if (!loose.length || !grouped.size) return plan

  const bySite: Counts = new Map()
  const byDomain: Counts = new Map()
  const homeSite = new Map<T.Tab, string>()
  for (const t of Tabs.list) {
    const home = grouped.has(t.id) ? t : Tabs.findAncestor(t, a => grouped.has(a.id))
    const site = home && siteOf(t)
    if (!home || !site) continue
    count(bySite, site, home)
    count(byDomain, domainOf(site), home)
    if (t === home) homeSite.set(home, site)
  }

  loose.sort((a, b) => a.index - b.index)
  for (const t of loose) {
    const site = siteOf(t)
    const domain = domainOf(site)
    const home =
      bestHome(bySite.get(site), h => homeSite.get(h) === site) ??
      bestHome(byDomain.get(domain), h => domainOf(homeSite.get(h) ?? '') === domain)
    if (!home) continue
    const tabs = plan.get(home)
    if (tabs) tabs.push(t)
    else plan.set(home, [t])
  }
  return plan
}

/** Puts the tabs, with their branches, last under their homes; returns how many moved */
export async function sortIntoGroups(ids: Iterable<ID>): Promise<number> {
  const plan = sortPlan(ids)
  let moved = 0
  for (const [home, tabs] of plan) {
    if (Tabs.byId[home.id] !== home) continue
    const items: T.ItemInfo[] = []
    for (const t of tabs) {
      for (const b of withBranch(t)) {
        items.push({ id: b.id, parentId: b === t ? NOID : b.parentId, panelId: b.panelId })
      }
    }
    // a home of the pinned list keeps its section in the panel, after the pinned tabs
    const branch = withBranch(home)
    const last = branch[branch.length - 1]
    let panelId = home.panelId
    let index = last.index + 1
    if (last.pinned) {
      let panel = Sidebar.panelsById[home.panelId]
      if (Settings.state.pinnedTabsPosition !== 'panel' || !Utils.isTabsPanel(panel)) {
        panel = Sidebar.panelsById[tabs[0].panelId]
      }
      if (!Utils.isTabsPanel(panel)) continue
      panelId = panel.id
      index = panel.startTabIndex
    }
    // the active tab stays in sight: a folded home opens for it
    if (home.folded && items.some(it => Tabs.byId[it.id]?.active)) Tabs.expTabsBranch(home.id)
    await Tabs.move(items, {}, { panelId, parentId: home.id, index }).catch(err => {
      Logs.err('Tabs.sortIntoGroups: Cannot move tabs', err)
    })
    moved += tabs.length
  }
  return moved
}
