import type * as T from 'src/types'
import { NOID } from 'src/defaults'
import * as Utils from 'src/utils'
import * as Logs from 'src/services/logs'
import * as Settings from 'src/services/settings'
import * as Sidebar from 'src/services/sidebar.fg'
import * as Tabs from 'src/services/tabs.fg'
import * as Windows from 'src/services/windows.fg'

/**
 * fork: the sidebar keeps its own tab list, changed before the browser answers and by the browser's
 * events. An event it misses, or two changes that cross, would leave the list wrong for good: tabs
 * drawn in the wrong place, containers that do not fold, drops that do nothing. So once the tabs are
 * quiet the list is compared with the browser, and follows it where they differ.
 */
const QUIET = 400
// looks in a row at a change that never ends (10 s): the browser refused it and its mark stayed
const MAX_WAIT = 25

let timer: number | undefined
let waited = 0
// what differed at the last look: it counts only when the next look shows the same
let seen = ''
let reloaded = false

export function checkSync(delay = QUIET): void {
  clearTimeout(timer)
  timer = setTimeout(() => {
    timer = undefined
    compare().catch(err => Logs.err('Tabs.checkSync: Cannot compare tabs', err))
  }, delay)
}

/** Work that always ends */
function working(): boolean {
  return Tabs.sorting || Tabs.tabsReinitializing || Tabs.changesPending() || Utils.GLOBAL_QUEUE.busy
}

/** Marks that a refused change can leave behind */
function marked(): boolean {
  return (
    Tabs.ignoreTabsEvents ||
    Tabs.attachingTabs.length > 0 ||
    Tabs.detachingTabIds.size > 0 ||
    Tabs.removingTabs.length > 0 ||
    Tabs.list.some(t => t.moving || t.unpinning)
  )
}

function clearMarks(): void {
  Logs.warn('Tabs.checkSync: a change never ended, going on without it')
  Tabs.setIgnoreTabsEventsState(false)
  Tabs.setAttachingTabs([])
  Tabs.detachingTabIds.clear()
  Tabs.setRemovingTabs([])
  Tabs.list.forEach(t => (t.moving = t.unpinning = undefined))
}

function busy(): boolean {
  if (working()) return true
  if (!marked()) waited = 0
  else if (++waited < MAX_WAIT) return true
  else clearMarks()
  return false
}

/** Every tab is drawn: a panel ends at the first tab of another one */
function allInPanels(): boolean {
  const drawn = Sidebar.panels.reduce((n, p) => n + (Utils.isTabsPanel(p) ? p.tabs.length : 0), 0)
  return drawn + Tabs.pinned.length === Tabs.list.length
}

async function compare(): Promise<void> {
  if (!Tabs.ready) return
  if (busy()) return checkSync()

  const native = await browser.tabs.query({ windowId: Windows.id })
  // something changed meanwhile and asked for its own look
  if (timer !== undefined || !Tabs.ready) return
  if (busy()) return checkSync()

  const inStep = native.every((n, i) => {
    const tab = Tabs.list[i]
    return tab?.id === n.id && tab.pinned === n.pinned
  })
  if (inStep && native.length === Tabs.list.length && allInPanels()) {
    seen = ''
    reloaded = false
    return
  }

  const now = native.map(n => `${n.id}${n.pinned ? 'p' : ''}`).join()
  if (seen !== now) {
    seen = now
    return checkSync()
  }
  seen = ''

  if (native.length !== Tabs.list.length || native.some(n => !Tabs.byId[n.id])) {
    if (reloaded) return
    reloaded = true
    Logs.warn('Tabs.checkSync: other tabs than in the browser, reloading')
    return Tabs.reinitTabs(0)
  }
  followBrowser(native)
}

/** Lays the list out as the browser has it. The tabs that were out of place leave their groups. */
export function followBrowser(native: { id: ID; pinned: boolean }[]): void {
  const next = native.map(n => Tabs.byId[n.id]).filter((t): t is T.Tab => !!t)
  const kept = longestRun(next.map(t => Tabs.list.indexOf(t)))
  const repinned = next.filter((t, i) => t.pinned !== native[i].pinned)
  const strays = next.filter((t, i) => !kept.has(i) && !repinned.includes(t))
  Logs.warn('Tabs.followBrowser: tabs out of place:', strays.length, 'pinned:', repinned.length)

  const parents = new Map(next.map(t => [t.id, t.parentId]))
  const leaving = new Set([...strays, ...repinned].map(t => t.id))
  Tabs.handOverSeps(strays, { leaving })
  Tabs.handOverSeps(repinned, { leaving, leavesScope: true })

  native.forEach((n, i) => (next[i].reactive.pinned = next[i].pinned = n.pinned))
  Tabs.list.splice(0, Tabs.list.length, ...next)
  Tabs.updateTabsIndexes()

  for (const tab of next) {
    if (leaving.has(tab.id) || leaving.has(tab.parentId)) leaveTornBranch(tab)
  }

  // the tabs of a panel stand together, in the order of the panels
  const order = Sidebar.panels.filter(Utils.isTabsPanel).map(p => p.id)
  const plain = next.filter(t => !t.pinned)
  const owns = plain.map(t => order.indexOf(t.panelId))
  const fits = longestRun(owns.map((own, i) => own * plain.length + i))
  let at = owns.find((own, i) => own >= 0 && fits.has(i)) ?? 0
  plain.forEach((tab, i) => {
    if (fits.has(i) && owns[i] >= 0) at = owns[i]
    else tab.panelId = order[at] ?? NOID
  })

  Sidebar.recalcTabsPanels()
  Tabs.updateTabsTree()
  Sidebar.recalcVisibleTabs()
  if (Settings.state.colorizeTabsBranches) Tabs.colorizeBranches()
  if (Settings.state.hideFoldedTabs || Settings.state.hideInact) Tabs.updateNativeTabsVisibility()

  for (const tab of next) {
    if (leaving.has(tab.id) || parents.get(tab.id) !== tab.parentId) Tabs.saveTabData(tab.id)
  }
  Tabs.cacheTabsData()
  Tabs.updateSuccessionDebounced(0)
  // a look at the result: another change may have come in
  checkSync()
}

/** A tab moved out of its parent's branch leaves it, or the tree takes in every tab between them */
export function leaveTornBranch(tab: T.Tab): void {
  const parent = Tabs.byId[tab.parentId] as T.Tab | undefined
  if (!parent) return
  if (parent.pinned) {
    // in the middle of another branch it would cut that branch in two: it joins it
    const next = Tabs.list[tab.index + 1] as T.Tab | undefined
    const around = Tabs.byId[next?.parentId ?? NOID] as T.Tab | undefined
    if (around && !around.pinned && around.index < tab.index) tab.parentId = around.id
    return
  }
  const before = Tabs.list[tab.index - 1] as T.Tab | undefined
  if (before === parent || (before && Tabs.findAncestor(before, a => a === parent))) return
  tab.parentId = NOID
}

/** Places in the list of the longest run of rising numbers: the tabs that need not move */
function longestRun(nums: number[]): Set<number> {
  const tails: number[] = []
  const prev: number[] = []
  nums.forEach((n, i) => {
    let lo = 0
    let hi = tails.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (nums[tails[mid]] < n) lo = mid + 1
      else hi = mid
    }
    prev[i] = lo ? tails[lo - 1] : -1
    tails[lo] = i
  })
  const run = new Set<number>()
  for (let i = tails[tails.length - 1] ?? -1; i !== -1; i = prev[i]) run.add(i)
  return run
}
