// Fork addition (MattFor/sidebery): named separator rows in the pinned list. A separator sits on
// the pinned tab that starts its group; the group runs to the next separator and takes each pinned
// tab's section along. A folded group draws only its separator.
import { reactive } from 'vue'
import type * as T from 'src/types'
import * as Settings from 'src/services/settings'
import * as Sidebar from 'src/services/sidebar.fg'
import * as Tabs from 'src/services/tabs.fg'
import { NOID } from 'src/defaults'

export const SEP_NAME_MAX = 100

/** The pinned tab whose separator name is being edited */
export const sepEdit = reactive({ id: NOID as ID })

export interface PinnedRow {
  id: ID
  kind: 'sep' | 'tab' | 'branch'
  /** a folded separator: how many tabs its group hides */
  count?: number
  /** a pinned tab drawn under its separator */
  first?: boolean
}

/** The rows the pinned list draws: separators, pinned tabs and their sections */
export function pinnedRows(pinned: ID[], branches: Record<ID, ID[]>): PinnedRow[] {
  const seps = Sidebar.pinnedBranchesInBar()
  const out: PinnedRow[] = []
  let folded: PinnedRow | null = null
  for (const id of pinned) {
    const tab = Tabs.byId[id]
    const first = seps && !!tab && tab.reactive.sep !== null
    if (first) {
      folded = { id, kind: 'sep' }
      out.push(folded)
      if (tab.reactive.sepFolded) folded.count = 0
      else folded = null
    }
    if (folded) {
      // branches is rebuilt on every tree change, so this count follows them
      folded.count = (folded.count ?? 0) + 1 + (tab?.isParent ? (Tabs.getBranchLen(id) ?? 0) : 0)
      continue
    }
    out.push(first ? { id, kind: 'tab', first } : { id, kind: 'tab' })
    for (const childId of branches[id] ?? []) out.push({ id: childId, kind: 'branch' })
  }
  return out
}

/** Pinned tabs of the same list as this one: all of them, or a panel's own */
function sameList(a: T.Tab, b: T.Tab): boolean {
  return Settings.state.pinnedTabsPosition !== 'panel' || a.panelId === b.panelId
}

/** The pinned tab that holds the separator of this tab's group, if the group has one */
export function sepHolder(tab: T.Tab): T.Tab | undefined {
  const root = tab.pinned ? tab : Sidebar.getPinnedRoot(tab)
  if (!root) return
  for (let i = root.index; i >= 0; i--) {
    const t = Tabs.list[i]
    if (!t?.pinned || !sameList(t, root)) continue
    if (t.sep !== undefined) return t
  }
}

/** The next pinned tab of this tab's group, leaving out the given ones */
function nextInGroup(tab: T.Tab, skip?: Set<ID>): T.Tab | undefined {
  for (let i = tab.index + 1; i < Tabs.list.length; i++) {
    const t = Tabs.list[i]
    if (!t?.pinned) return
    if (!sameList(t, tab) || skip?.has(t.id)) continue
    if (t.sep !== undefined) return
    return t
  }
}

export function setSep(tab: T.Tab, name: string | undefined, folded = false): void {
  if (name !== undefined) name = name.slice(0, SEP_NAME_MAX)
  if (tab.sep === name && !!tab.sepFolded === (name !== undefined && folded)) return
  tab.sep = name
  tab.reactive.sep = name ?? null
  tab.reactive.sepFolded = tab.sepFolded = name !== undefined && folded
  Tabs.saveTabData(tab.id)
  Tabs.cacheTabsData()
}

/**
 * A tab leaves its group (closed, unpinned, moved away): its separator goes to the next pinned tab
 * of the group. The last tab of a group takes the separator along when it moves within the pinned
 * list; when it leaves the list (closed, unpinned) the separator goes.
 */
export function handOverSep(tab: T.Tab, leaving?: Set<ID>, leavesList?: boolean): void {
  if (tab.sep === undefined) return
  const moved = movedFrom.get(tab.id)
  movedFrom.delete(tab.id)
  let next = moved && moved.time + 1000 > Date.now() ? Tabs.byId[moved.next] : undefined
  if (!next?.pinned || next.sep !== undefined || leaving?.has(next.id))
    next = nextInGroup(tab, leaving)
  if (!next && !leavesList) return
  if (next) {
    setSep(next, tab.sep, tab.sepFolded)
    handedTo.set(tab.id, next.id)
    if (handedTo.size > 256) handedTo.delete(handedTo.keys().next().value as ID)
  }
  setSep(tab, undefined)
}

/** Which tab got the separator of a tab that left its group */
const handedTo = new Map<ID, ID>()

/** Where the group of a separator's tab went on before the browser moved that tab */
const movedFrom = new Map<ID, { time: number; next: ID }>()

/** The browser unpins a tab after moving it to the end of the pinned tabs: note its group first */
export function noteSepMove(tab: T.Tab): void {
  if (tab.sep === undefined || !tab.pinned) return
  movedFrom.set(tab.id, { time: Date.now(), next: nextInGroup(tab)?.id ?? NOID })
  if (movedFrom.size > 64) movedFrom.delete(movedFrom.keys().next().value as ID)
}

/**
 * A closed tab came back (undo, reopen): it takes its separator back from the tab that got it,
 * following hand-overs past tabs that closed with it.
 */
export function reclaimSep(tab: T.Tab, oldId: ID, name: string, folded?: boolean): void {
  if (!tab.pinned) return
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

export function addSep(tab: T.Tab): void {
  if (!tab.pinned || tab.sep !== undefined) return
  setSep(tab, '')
  sepEdit.id = tab.id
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

/** A tab activated inside a folded group opens the group */
export function showSepGroupOf(tab: T.Tab): void {
  const holder = sepHolder(tab)
  if (holder?.sepFolded) foldSep(holder, false)
}
