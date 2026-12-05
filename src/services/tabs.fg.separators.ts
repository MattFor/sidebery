// Fork addition (MattFor/sidebery): named separators and containers. A separator sits on the tab
// that starts its group. The group holds that tab and its next siblings (same parent, or the same
// pinned list), each with its branch. A container's group ends at the sibling marked sepEnd; a plain
// separator's group runs to the next plain separator and holds the containers on its way.
// A folded group draws only its separator.
import { reactive } from 'vue'
import type * as T from 'src/types'
import * as Settings from 'src/services/settings'
import * as Sidebar from 'src/services/sidebar.fg'
import * as Tabs from 'src/services/tabs.fg'
import * as Selection from 'src/services/selection.fg'
import * as Logs from 'src/services/logs'
import { NOID } from 'src/defaults'

export const SEP_NAME_MAX = 100

/** The tab whose separator name is being edited */
export const sepEdit = reactive({ id: NOID as ID })

export type BoxPos = 'top' | 'mid' | 'end' | 'solo'
/** A container a row is drawn in: x is the indent of its group, in tree levels from the row's edge */
export interface SepBox {
  x: number
  pos: BoxPos
}

export interface SepRow {
  id: ID
  kind: 'sep' | 'tab' | 'branch'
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
}
export type PinnedRow = SepRow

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

/**
 * Rows in the order a list draws them, with separators put in and folded groups left out.
 * lvlOf: the indent of a tab, in tree levels; a branch row's own edge is one level in.
 */
export function withSeps(items: SepRow[], lvlOf: (tab: T.Tab) => number): SepRow[] {
  // Read every tab's marks, so a computed list follows them
  let any = false
  for (const r of items) {
    const t = Tabs.byId[r.id]
    if (t && (t.reactive.sep !== null || t.reactive.sepEnd) && drawsSeps(t)) any = true
  }
  if (!any) return items

  // Containers: a separator whose group meets an end mark before another separator
  const boxHeads = new Set<ID>()
  const lastHead = new Map<string, ID>()
  for (const r of items) {
    const t = Tabs.byId[r.id]
    if (!t) continue
    const scope = scopeOf(t)
    if (t.reactive.sep !== null) lastHead.set(scope, t.id)
    const head = t.reactive.sepEnd ? lastHead.get(scope) : undefined
    if (head !== undefined) {
      boxHeads.add(head)
      lastHead.delete(scope)
    }
  }

  interface Group {
    box: boolean
    folded: boolean
    ended: boolean
    x: number
    row?: SepRow
    last?: SepRow
  }
  const plain = new Map<string, Group>()
  const boxes = new Map<string, Group>()
  const around = new Map<ID, Group[]>()
  const rowGroups = new Map<SepRow, Group[]>()
  const hidden = new Set<ID>()
  const out: SepRow[] = []
  const place = (row: SepRow, groups: Group[]) => {
    out.push(row)
    const inBoxes = groups.filter(g => g.box)
    if (!inBoxes.length) return
    rowGroups.set(row, inBoxes)
    for (const g of inBoxes) g.last = row
  }

  for (const r of items) {
    const t = Tabs.byId[r.id]
    if (!t) {
      out.push(r)
      continue
    }
    const scope = scopeOf(t)
    const up = around.get(t.parentId) ?? []
    const upHidden = hidden.has(t.parentId)
    if (boxes.get(scope)?.ended) boxes.delete(scope)
    if (t.reactive.sep !== null && drawsSeps(t)) {
      const g: Group = {
        box: boxHeads.has(t.id),
        folded: t.reactive.sepFolded,
        ended: false,
        x: lvlOf(t),
      }
      if (g.box) boxes.set(scope, g)
      else {
        plain.set(scope, g)
        boxes.delete(scope)
      }
      const outer = g.box ? plain.get(scope) : undefined
      if (!upHidden && !outer?.folded) {
        g.row = { id: t.id, kind: 'sep', x: g.x }
        if (g.box) g.row.box = true
        if (g.folded) g.row.count = 0
        place(g.row, outer ? [...up, outer, g] : [...up, g])
      }
    }
    const own: Group[] = []
    const p = plain.get(scope)
    const b = boxes.get(scope)
    if (p) own.push(p)
    if (b) own.push(b)
    around.set(t.id, own.length ? [...up, ...own] : up)
    if (b && t.reactive.sepEnd) b.ended = true

    if (upHidden || own.some(g => g.folded)) {
      hidden.add(t.id)
      if (upHidden) continue
      // branches is rebuilt on every tree change, so this count follows them
      const len = 1 + (t.isParent ? (Tabs.getBranchLen(t.id) ?? 0) : 0)
      for (const g of own) if (g.folded && g.row) g.row.count = (g.row.count ?? 0) + len
      continue
    }
    const row: SepRow = { ...r }
    if (t.reactive.sep !== null && drawsSeps(t)) row.first = true
    place(row, [...up, ...own])
  }

  for (const [row, groups] of rowGroups) {
    const ox = row.kind === 'branch' ? 1 : 0
    row.boxes = groups.map(g => {
      const pos: BoxPos =
        g.row === row ? (g.last === row ? 'solo' : 'top') : g.last === row ? 'end' : 'mid'
      return { x: g.x - ox, pos }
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

/** The end mark that closes the group of the separator at sibs[i], if it is a container */
function boxEnd(sibs: T.Tab[], i: number): T.Tab | undefined {
  for (let j = i; j < sibs.length; j++) {
    if (j > i && sibs[j].sep !== undefined) return
    if (sibs[j].sepEnd) return sibs[j]
  }
}

/** The groups a tab lies in, among its siblings: its plain group's head and its container's */
function groupsOf(tab: T.Tab, sibs = siblings(tab)): { plain?: T.Tab; box?: T.Tab; end?: T.Tab } {
  let plain: T.Tab | undefined
  let box: T.Tab | undefined
  let end: T.Tab | undefined
  for (let i = 0; i < sibs.length; i++) {
    const t = sibs[i]
    if (t.sep !== undefined) {
      end = boxEnd(sibs, i)
      if (end) box = t
      else {
        plain = t
        box = undefined
      }
    }
    if (t === tab) break
    if (box && t === end) box = end = undefined
  }
  return { plain, box, end: box ? end : undefined }
}

/**
 * A drop right under a row, among the children of parentId: the container end it lands after,
 * when the row is that end or the last row of its branch.
 */
export function boxEndBefore(parentId: ID, rowId: ID): ID {
  let t = Tabs.byId[rowId]
  for (let guard = 64; t && t.parentId !== parentId && guard--;) t = Tabs.byId[t.parentId]
  if (!t?.sepEnd || t.pinned || t.parentId !== parentId) return NOID
  return groupsOf(t).box ? t.id : NOID
}

/** The tab whose separator heads this tab's innermost group, if it lies in one */
export function sepHolder(tab: T.Tab): T.Tab | undefined {
  const { plain, box } = groupsOf(tab)
  return box ?? plain
}

/** The next sibling in this tab's container, leaving out the given ones */
function nextInBox(tab: T.Tab, sibs: T.Tab[], skip?: Set<ID>): T.Tab | undefined {
  if (tab.sepEnd) return
  for (let i = sibs.indexOf(tab) + 1; i < sibs.length; i++) {
    const t = sibs[i]
    if (t.sep !== undefined) return
    if (!skip?.has(t.id)) return t
    if (t.sepEnd) return
  }
}

/** The next sibling of this tab's plain group, leaving out the given ones */
function nextInPlain(tab: T.Tab, sibs: T.Tab[], skip?: Set<ID>): T.Tab | undefined {
  for (let i = sibs.indexOf(tab) + 1; i < sibs.length; i++) {
    const t = sibs[i]
    if (t.sep !== undefined) return
    if (!skip?.has(t.id)) return t
  }
}

/** The sibling before this tab in its container, leaving out the given ones */
function prevInBox(tab: T.Tab, sibs: T.Tab[], skip?: Set<ID>): T.Tab | undefined {
  if (tab.sep !== undefined) return
  for (let i = sibs.indexOf(tab) - 1; i >= 0; i--) {
    const t = sibs[i]
    if (!skip?.has(t.id)) return t.sepEnd ? undefined : t
    if (t.sep !== undefined) return
  }
}

export function setSep(tab: T.Tab, name: string | undefined, folded = false): void {
  if (name !== undefined) name = name.slice(0, SEP_NAME_MAX)
  if (tab.sep === name && !!tab.sepFolded === (name !== undefined && folded)) return
  tab.sep = name
  tab.reactive.sep = name ?? null
  tab.reactive.sepFolded = tab.sepFolded = name !== undefined && folded
  saved(tab)
}

export function setSepEnd(tab: T.Tab, end: boolean): void {
  if (!!tab.sepEnd === end) return
  tab.sepEnd = end ? true : undefined
  tab.reactive.sepEnd = end
  saved(tab)
}

function saved(tab: T.Tab): void {
  Tabs.saveTabData(tab.id)
  Tabs.cacheTabsData()
  // The pinned list follows the marks by itself; the panel list draws them from its visible rows
  if (tab.pinned || (Sidebar.pinnedBranchesInBar() && Sidebar.getPinnedRoot(tab))) return
  Sidebar.recalcVisibleTabs(tab.panelId)
}

/** A tab's siblings as they were before the browser moved it on its way out (unpin) */
function sibsOf(tab: T.Tab): T.Tab[] {
  const moved = movedFrom.get(tab.id)
  movedFrom.delete(tab.id)
  if (!moved || moved.time + 1000 < Date.now()) return siblings(tab)
  const sibs = moved.sibs.map(id => Tabs.byId[id]).filter(t => !!t)
  sibs.splice(moved.at, 0, tab)
  return sibs
}

/**
 * A tab leaves its group (closed, unpinned, moved away). Its separator goes to the next sibling
 * of the group, its end mark to the one before. When the whole group leaves with it, both stay
 * if it stays among the same siblings (leavesScope false), and go otherwise. only: hand over
 * just that mark.
 */
export function handOverSep(
  tab: T.Tab,
  leaving?: Set<ID>,
  leavesScope?: boolean,
  only?: 'sep' | 'end'
): void {
  if (tab.sep === undefined && !tab.sepEnd) return
  const sibs = sibsOf(tab)
  if (tab.sep !== undefined && only !== 'end') {
    const box = !!boxEnd(sibs, sibs.indexOf(tab))
    const next = box ? nextInBox(tab, sibs, leaving) : nextInPlain(tab, sibs, leaving)
    if (next) {
      setSep(next, tab.sep, tab.sepFolded)
      handedTo.set(tab.id, next.id)
      if (handedTo.size > 256) handedTo.delete(handedTo.keys().next().value as ID)
    }
    if (next || leavesScope) setSep(tab, undefined)
  }
  if (tab.sepEnd && only !== 'sep') {
    const prev = prevInBox(tab, sibs, leaving)
    if (prev) {
      setSepEnd(prev, true)
      endTo.set(tab.id, prev.id)
      if (endTo.size > 256) endTo.delete(endTo.keys().next().value as ID)
    }
    if (prev || leavesScope) setSepEnd(tab, false)
  }
}

/** Which tab got the separator of a tab that left its group */
const handedTo = new Map<ID, ID>()
/** Which tab got the end mark of a tab that left its container */
const endTo = new Map<ID, ID>()

/** A tab's siblings before the browser moved it on its way out (unpin): its group as it was */
const movedFrom = new Map<ID, { time: number; sibs: ID[]; at: number }>()

/** The browser unpins a tab after moving it to the end of the pinned tabs: note its group first */
export function noteSepMove(tab: T.Tab): void {
  if (tab.sep === undefined && !tab.sepEnd) return
  const sibs = siblings(tab)
  const at = sibs.indexOf(tab)
  movedFrom.set(tab.id, { time: Date.now(), sibs: sibs.filter(t => t !== tab).map(t => t.id), at })
  if (movedFrom.size > 64) movedFrom.delete(movedFrom.keys().next().value as ID)
}

/**
 * A closed tab came back (undo, reopen): it takes its separator and its end mark back from the
 * tabs that got them, following hand-overs past tabs that closed with it.
 */
export function reclaimSep(
  tab: T.Tab,
  oldId: ID,
  name: string | undefined,
  folded?: boolean,
  end?: boolean
): void {
  if (!drawsSeps(tab)) return
  if (name !== undefined) {
    let id = handedTo.get(oldId)
    for (let guard = 64; id !== undefined && guard--; id = handedTo.get(id)) {
      const holder = Tabs.byId[id]
      if (holder?.sep === name) {
        setSep(holder, undefined)
        break
      }
    }
    setSep(tab, name, folded)
  }
  if (end) {
    let id = endTo.get(oldId)
    for (let guard = 64; id !== undefined && guard--; id = endTo.get(id)) {
      const holder = Tabs.byId[id]
      if (holder?.sepEnd) {
        setSepEnd(holder, false)
        break
      }
    }
    setSepEnd(tab, true)
  }
}

export function addSep(tab: T.Tab): void {
  if (!drawsSeps(tab) || tab.sep !== undefined) return
  setSep(tab, '')
  sepEdit.id = tab.id
}

export function removeSep(tab: T.Tab): void {
  const { end } = groupsOf(tab)
  if (end && end !== tab) setSepEnd(end, false)
  setSepEnd(tab, false)
  setSep(tab, undefined)
}

/** The tabs a selection puts in a container: the topmost ones, in list order */
export function boxTabs(ids: ID[]): T.Tab[] {
  const sel = new Set(ids)
  const tabs: T.Tab[] = []
  for (const id of ids) {
    const tab = Tabs.byId[id]
    if (!tab || Tabs.findAncestor(tab, t => sel.has(t.id))) continue
    if (drawsSeps(tab)) tabs.push(tab)
  }
  return tabs.sort((a, b) => a.index - b.index)
}

/**
 * Put the selected tabs in a new container: they move together under the first one's parent,
 * where it was, with a separator above them and an end mark on the last.
 */
export async function boxSelected(ids: ID[]): Promise<void> {
  const tabs = boxTabs(ids)
  const first = tabs[0]
  if (!first) return
  const leaving = new Set(tabs.map(t => t.id))
  for (const tab of tabs) handOverSep(tab, leaving, true)

  const scope = scopeOf(first)
  const apart = tabs.some((t, i) => {
    if (scopeOf(t) !== scope) return true
    if (i === 0) return false
    const sibs = siblings(t)
    return sibs[sibs.indexOf(t) - 1] !== tabs[i - 1]
  })
  if (apart) {
    const items = Tabs.getTabsInfo(tabs.map(t => t.id))
    const at = first.index
    await Tabs.move(
      items,
      {},
      {
        index: at,
        parentId: first.pinned ? NOID : first.parentId,
        panelId: first.panelId,
        pinned: first.pinned,
      }
    )
  }
  const head = Tabs.byId[first.id]
  const last = Tabs.byId[tabs[tabs.length - 1].id]
  if (!head || !last) return Logs.warn('Tabs.boxSelected: tabs are gone')
  setSep(head, '')
  setSepEnd(last, true)
  Selection.resetSelection()
  sepEdit.id = head.id
}

export function foldSep(tab: T.Tab, folded: boolean): void {
  if (tab.sep !== undefined) setSep(tab, tab.sep, folded)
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

/** A tab activated inside folded groups opens them, its parents' groups too */
export function showSepGroupOf(tab: T.Tab): void {
  if (!Tabs.list.some(t => t.sepFolded)) return
  for (let t: T.Tab | undefined = tab, guard = 64; t && guard--; t = Tabs.byId[t.parentId]) {
    const { plain, box } = groupsOf(t)
    if (box?.sepFolded) foldSep(box, false)
    if (plain?.sepFolded) foldSep(plain, false)
  }
}
