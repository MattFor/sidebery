import * as T from 'src/types'
import * as E from 'src/enums'
import * as D from 'src/defaults'
import * as Utils from 'src/utils'
import { translate } from 'src/dict'
import * as Settings from 'src/services/settings'
import * as Sidebar from 'src/services/sidebar.fg'
import * as Windows from 'src/services/windows.fg'
import * as Selection from 'src/services/selection.fg'
import * as Containers from 'src/services/containers'
import * as Bookmarks from 'src/services/bookmarks.fg'
import * as Tabs from 'src/services/tabs.fg'
import * as Logs from 'src/services/logs'
import * as IPC from 'src/services/ipc'
import * as TabsSync from 'src/services/tabs.fg.sync'
import * as Permissions from 'src/services/permissions.fg'
import * as Search from 'src/services/search.fg'
import * as Mouse from 'src/services/mouse.fg'

import * as DnD from 'src/services/drag-and-drop.fg'

export const enum DndPointerMode {
  None = 0,
  Between = 1,
  Inside = 2,
}

export const DndPointerModeNames = {
  [DndPointerMode.None]: 'none',
  [DndPointerMode.Between]: 'between',
  [DndPointerMode.Inside]: 'inside',
}

export interface DragAndDropState {
  isStarted: boolean

  pointerExpanding: boolean
  pointerMode: DndPointerMode
  pointerLvl: number
  pointerHover: boolean
  pointerLeft: number

  dstType: E.DropType
  dstIndex: number
  dstParentId: ID
  dstPin: boolean
  dstInPinned: boolean
  dstPanelId: ID
  dstBarRowId: ID
  dstBarEdge: '' | 'before' | 'after'
  /** fork: the dropped tabs go first in a group of this tab: the one of its head dstSepAt */
  dstSepId: ID
  dstSepAt: number
  /** fork: the dropped tabs go last in the container this tab ends */
  dstEndId: ID

  dragTooltipTitle: string
  dragTooltipInfo: string
}

export let reactive: DragAndDropState = {
  isStarted: false,
  pointerExpanding: false,
  pointerMode: DndPointerMode.None,
  pointerLvl: 0,
  pointerHover: false,
  pointerLeft: 0,
  dstType: E.DropType.Nowhere,
  dstIndex: -1,
  dstParentId: D.NOID,
  dstPanelId: D.NOID,
  dstPin: false,
  dstInPinned: false,
  dstBarRowId: D.NOID,
  dstBarEdge: '',
  dstSepId: D.NOID,
  dstSepAt: 0,
  dstEndId: D.NOID,
  dragTooltipTitle: '',
  dragTooltipInfo: '',
}

export let isStarted = false
export let dropMode: 'auto' | 'copy' = 'auto'
export let items: T.DragItem[] = []
export let isExternal = false
export let startX = 0
export let startY = 0

export let srcType = E.DragType.Nothing
export let srcIncognito = false
export let srcPin = false
export let srcWinId = D.NOID
export let srcPanelId = D.NOID
export let srcIndex = -1

export let dragEndedRecently = false
export let droppedRecently = false
export let dragInfo: T.DragInfo | null = null

let currentSearchQuery = ''
let lastDragStartTime = 0

export function reactivate(r: T.Reactivator<DragAndDropState>) {
  reactive = r(reactive)
}

/**
 * Start dragging something
 */
export function start(info: T.DragInfo, dstType?: E.DropType, dstPanelId?: ID): void {
  if (info.windowId === undefined) info.windowId = Windows.id
  if (info.panelId === undefined) info.panelId = Sidebar.activePanelId

  lastDragStartTime = Date.now()

  // Disable auto-switching active panel on mouseleave
  if (Sidebar.switchOnMouseLeave) Sidebar.setSwitchOnMouseLeaveState(false)

  if (
    (info.type === E.DragType.Tabs || info.type === E.DragType.TabsPanel) &&
    info.windowId === Windows.id &&
    info.items &&
    info.items.length > 1
  ) {
    const activeItem = info.items.find(i => i.id === Tabs.activeId)
    if (activeItem) {
      const dndIds = info.items.map(i => i.id)
      Tabs.updateSuccessionDebounced(0, dndIds)
    }
  }

  srcType = info.type
  isExternal = info.windowId !== Windows.id
  items = info.items || []
  startX = info.x
  startY = info.y
  srcIncognito = info.incognito ?? false
  srcPin = info.pinnedTabs ?? false
  srcWinId = info.windowId
  srcPanelId = info.panelId
  srcIndex = info.index ?? -1
  dropMode = info.copy ? 'copy' : 'auto'
  reactive.dstPanelId = dstPanelId ?? info.panelId

  if (dstType) DnD.reactive.dstType = dstType
  updateTooltip(info)

  DnD.reactive.isStarted = isStarted = true

  currentSearchQuery = Search.query
  if (Search.active) {
    requestAnimationFrame(() => {
      Selection.preserveSelection()
      Search.stop(true)
      Selection.allowSelectionReset()
      Sidebar.updateBounds()
    })
  }
}

function updateTooltip(info: T.DragInfo): void {
  if (!info.items) return
  if (info.type === E.DragType.Tabs) {
    if (info.items.length === 1) {
      DnD.reactive.dragTooltipTitle = info.items[0].title ?? ''
      DnD.reactive.dragTooltipInfo = info.items[0].url ?? ''
    } else {
      const label = translate('dnd.tooltip.tabs', info.items.length)
      DnD.reactive.dragTooltipTitle = `${info.items.length} ${label}`
      DnD.reactive.dragTooltipInfo = ''
    }
  } else if (info.type === E.DragType.Bookmarks) {
    if (info.items.length === 1) {
      DnD.reactive.dragTooltipTitle = info.items[0].title ?? ''
      DnD.reactive.dragTooltipInfo = info.items[0].url ?? ''
    } else {
      const label = translate('dnd.tooltip.bookmarks', info.items.length)
      DnD.reactive.dragTooltipTitle = `${info.items.length} ${label}`
      DnD.reactive.dragTooltipInfo = ''
    }
  } else if (info.type === E.DragType.BookmarksPanel) {
    DnD.reactive.dragTooltipTitle = translate('dnd.tooltip.bookmarks_panel')
    DnD.reactive.dragTooltipInfo = ''
  } else if (info.type === E.DragType.TabsPanel) {
    const panel = Sidebar.panelsById[info.panelId ?? D.NOID]
    if (panel?.name) {
      DnD.reactive.dragTooltipTitle = `"${panel.name}" ${translate('dnd.tooltip.tabs_panel')}`
      DnD.reactive.dragTooltipInfo = ''
    } else {
      DnD.reactive.dragTooltipTitle = '---'
      DnD.reactive.dragTooltipInfo = ''
    }
  } else if (info.type === E.DragType.NavItem) {
    DnD.reactive.dragTooltipTitle = translate('dnd.tooltip.nav_item')
    DnD.reactive.dragTooltipInfo = ''
  } else if (info.type === E.DragType.NewTab) {
    DnD.reactive.dragTooltipTitle = translate('dnd.tooltip.new_tab')
    DnD.reactive.dragTooltipInfo = ''
  } else if (info.type === E.DragType.History) {
    DnD.reactive.dragTooltipTitle = info.items[0].title ?? ''
    DnD.reactive.dragTooltipInfo = info.items[0].url ?? ''
  } else {
    DnD.reactive.dragTooltipTitle = '---'
    DnD.reactive.dragTooltipInfo = ''
  }
}

export function reset(): void {
  srcType = E.DragType.Nothing
  isExternal = false
  items = []
  startX = 0
  startY = 0
  srcIncognito = false
  srcPin = false
  srcWinId = D.NOID
  srcPanelId = D.NOID
  srcIndex = -1
  dropMode = 'auto'

  reactive.dstType = E.DropType.Nowhere
  reactive.dstIndex = -1
  reactive.dstPanelId = D.NOID
  reactive.dstPin = false
  reactive.dstInPinned = false
  reactive.dstBarRowId = D.NOID
  reactive.dstSepId = D.NOID
  reactive.dstEndId = D.NOID
  reactive.dstParentId = D.NOID

  reactive.isStarted = isStarted = false
  if (!Mouse.mouseIn && Tabs.tabsWithLockedHeight.size) Tabs.unlockTabsHeight()

  resetExpandTimeout()
  resetTabActivateTimeout()
  resetPanelSwitchTimeout()
  resetSubPanelOpenTimeout()

  if (currentSearchQuery) {
    requestAnimationFrame(() => {
      Search.reactive.rawQuery = currentSearchQuery
      Search.search(currentSearchQuery)
      currentSearchQuery = ''
    })
  }
}

function resetDragPointer(): void {
  if (pointerEl) pointerEl.style.transform = 'translateY(0px)'

  reactive.pointerMode = DndPointerMode.None
  reactive.pointerExpanding = false
  reactive.pointerLvl = 0
  reactive.pointerHover = false

  xLock = false
  yLock = false
  pointerPos = 0
  dropLvlOffset = 0
  prevDropLvlOffset = 0
  dropPos = 0
  inPointerArea = false
}

let _expandTimeout: number | undefined
function expandTimeout(cb: () => void, delay?: number): void {
  clearTimeout(_expandTimeout)
  if (delay === 0) return cb()
  if (delay && delay < 0) return
  _expandTimeout = setTimeout(() => cb(), delay ?? Settings.state.dndExpDelay)
}
function resetExpandTimeout(): void {
  clearTimeout(_expandTimeout)
}

let _tabActivateTimeout: number | undefined
function tabActivateTimeout(cb: () => void, delay: number): void {
  clearTimeout(_tabActivateTimeout)
  if (delay === 0) return cb()
  if (delay < 0) return
  _tabActivateTimeout = setTimeout(() => cb(), delay)
}
function resetTabActivateTimeout(): void {
  clearTimeout(_tabActivateTimeout)
}

let _panelSwitchTimeout: number | undefined
function panelSwitchTimeout(cb: () => void, delay: number): void {
  clearTimeout(_panelSwitchTimeout)
  if (delay === 0) return cb()
  if (delay < 0) return
  _panelSwitchTimeout = setTimeout(() => cb(), delay)
}
function resetPanelSwitchTimeout(): void {
  clearTimeout(_panelSwitchTimeout)
}

let _subPanelOpenTimeout: number | undefined
function subPanelOpenTimeout(cb: () => void, delay: number) {
  clearTimeout(_subPanelOpenTimeout)
  if (delay === 0) return cb()
  if (delay < 0) return
  _subPanelOpenTimeout = setTimeout(() => cb(), delay)
}
function resetSubPanelOpenTimeout(): void {
  clearTimeout(_subPanelOpenTimeout)
}

function getDstInfo(): T.DstPlaceInfo {
  const info: T.DstPlaceInfo = {
    panelId: DnD.reactive.dstPanelId,
    parentId: DnD.reactive.dstParentId,
    index: DnD.reactive.dstIndex,
  }
  const toTabs = DnD.reactive.dstType === E.DropType.Tabs

  if (DnD.reactive.dstPin) info.pinned = true
  else if (toTabs) info.pinned = false

  const dstPanel = getDstPanel(DnD.reactive.dstType, info.panelId ?? D.NOID)
  if (!dstPanel) return info

  info.panelId = dstPanel.id

  if (Windows.incognito !== DnD.srcIncognito) info.containerId = D.CONTAINER_ID

  if (Utils.isTabsPanel(dstPanel) && !Windows.incognito) {
    if (dstPanel.dropTabCtx === D.CONTAINER_ID) info.containerId = D.CONTAINER_ID
    else {
      const dstContainer = Containers.reactive.byId[dstPanel.dropTabCtx ?? '']
      if (dstContainer) info.containerId = dstPanel.dropTabCtx
    }
  }

  if (info.index === -1 || DnD.reactive.dstInPinned) {
    info.index = getDstIndexInside(DnD.reactive.dstType, info)
    info.inside = true
  }
  return info
}

function getInitialDstType(): E.DropType {
  const actPanel = Sidebar.panelsById[Sidebar.activePanelId]
  if (Utils.isTabsPanel(actPanel)) return E.DropType.Tabs
  if (Utils.isBookmarksPanel(actPanel)) return E.DropType.Bookmarks
  return E.DropType.Nowhere
}

function getDstPanel(dstType: E.DropType, dstPanelId: ID): T.Panel | undefined {
  let dstPanel
  if (dstPanelId === Sidebar.subPanels.bookmarks?.id) dstPanel = Sidebar.subPanels.bookmarks
  else dstPanel = Sidebar.panelsById[dstPanelId]
  if (!dstPanel && dstType === E.DropType.Tabs) {
    const actPanel = Sidebar.panelsById[Sidebar.activePanelId]
    if (Utils.isTabsPanel(actPanel)) dstPanel = actPanel
  }
  return dstPanel
}

function getDstIndexInside(dstType: E.DropType, dst: T.DstPlaceInfo): number {
  const dstPanel = getDstPanel(dstType, dst.panelId ?? D.NOID)
  if (!dstPanel) return 0

  // To the last position in branch / configured position in panel
  if (
    Utils.isTabsPanel(dstPanel) &&
    (dstType === E.DropType.Tabs || dstType === E.DropType.TabsPanel)
  ) {
    const parent = Tabs.byId[dst.parentId ?? D.NOID]
    if (parent && !parent.pinned) {
      const branchLen = Tabs.getBranchLen(parent.id) ?? 0
      return parent.index + branchLen + 1
    } else {
      // Use the setting to determine whether to drop at start or end;
      // a pinned tab's child goes where tabs opened from it go
      const toStart = parent
        ? Settings.state.moveNewTabPin === 'start'
        : Settings.state.dndTabToPanelPos === 'start'
      return toStart ? dstPanel.startTabIndex : (dstPanel.nextTabIndex ?? Tabs.list.length)
    }
  }
  // To the last position in bookmarks children list
  else if (
    dstType === E.DropType.Bookmarks ||
    dstType === E.DropType.BookmarksPanel ||
    dstType === E.DropType.BookmarksSubPanelBtn
  ) {
    const parent = Bookmarks.byId.get(dst.parentId ?? D.NOID)
    return parent?.children?.length || 0
  }
  return 0
}

function getSrcInfo(): T.SrcPlaceInfo {
  return {
    windowId: DnD.srcWinId,
    panelId: DnD.srcPanelId,
    pinned: DnD.srcPin,
  }
}

function assertExpandMod(e: DragEvent): boolean {
  if (Settings.state.dndExpMod === 'alt' && e.altKey) return true
  else if (Settings.state.dndExpMod === 'shift' && e.shiftKey) return true
  else if (Settings.state.dndExpMod === 'ctrl' && e.ctrlKey) return true
  else return false
}

function assertTabActivateMod(e: DragEvent): boolean {
  if (Settings.state.dndTabActMod === 'alt' && e.altKey) return true
  else if (Settings.state.dndTabActMod === 'shift' && e.shiftKey) return true
  else if (Settings.state.dndTabActMod === 'ctrl' && e.ctrlKey) return true
  else return false
}

function applyLvlOffset(lvl: number, dst: T.DstPlaceInfo): void {
  if (lvl < 0) lvl = 0

  let panel
  if (Sidebar.subPanelActive && Sidebar.subPanelType === E.SubPanelType.Bookmarks) {
    panel = Sidebar.subPanels.bookmarks
  } else {
    panel = Sidebar.panelsById[dst.panelId ?? D.NOID]
  }
  if (!panel) return
  let parentBounds = panel.bounds?.find(b => b.id === dst.parentId)
  let prevParentBounds: T.ItemBounds | undefined
  if (parentBounds && parentBounds.lvl >= lvl) {
    while (parentBounds && parentBounds.lvl >= lvl) {
      prevParentBounds = parentBounds
      parentBounds = panel.bounds?.find(b => b.id === parentBounds?.parent)
    }
    if (!parentBounds) {
      if (Utils.isTabsPanel(panel)) {
        dst.parentId = -1
      } else if (Utils.isBookmarksPanel(panel)) {
        if (panel.rootId !== D.NOID && panel.rootId !== D.BKM_ROOT_ID) {
          let offset = panel.reactive.rootOffset
          if (offset > 0) {
            let parent = Bookmarks.byId.get(panel.rootId)
            while (parent && offset--) {
              parent = Bookmarks.byId.get(parent.parentId)
            }
            dst.parentId = parent?.id ?? D.BKM_OTHER_ID
          } else {
            dst.parentId = panel.rootId
          }
        } else {
          dst.parentId = D.BKM_OTHER_ID
        }
        const dstParent = Bookmarks.byId.get(dst.parentId)
        if (dstParent) dst.index = dstParent.children?.length ?? -1
      }
    } else {
      dst.parentId = parentBounds.id
      if (prevParentBounds && Utils.isBookmarksPanel(panel)) {
        dst.index = prevParentBounds.index + 1
      }
    }
  }
}

/** fork: how much of a row, at each of its two edges, drops between rows; the middle nests */
export function dropEdge(size: number): number {
  const share = Math.min(45, Math.max(10, Number(Settings.state.dndEdgeSize) || 33))
  return Math.round((size * share) / 100)
}

/**
 * Where a drop on a pinned tab lands, by the edges normal tabs use (Sidebar.calcTabsBounds):
 * the leading edge goes before it, the trailing one after it, the middle nests under it.
 * A drag that cannot nest goes before it anywhere, as it always did.
 */
export function getPinnedDropPos(
  rect: { left: number; top: number; width: number; height: number },
  x: number,
  y: number,
  vertical: boolean,
  nest: boolean
): 'before' | 'inside' | 'after' {
  const size = vertical ? rect.height : rect.width
  const pos = vertical ? y - rect.top : x - rect.left
  const edge = dropEdge(size)
  if (!nest || pos < edge) return 'before'
  if (pos >= size - edge) return 'after'
  return 'inside'
}

function setPinnedTabDst(e: DragEvent, tab: T.Tab): void {
  const position = Settings.state.pinnedTabsPosition
  const vertical = position === 'left' || position === 'right' || Settings.state.pinnedTabsList
  // Where the list draws branches, a pinned tab nests too: it becomes a normal tab under the target
  const srcPinned = srcPin || items.some(i => Tabs.byId[i.id]?.pinned)
  const nest =
    Settings.state.tabsTree &&
    !Settings.state.pinnedAutoGroup &&
    srcType === E.DragType.Tabs &&
    (!srcPinned || (Sidebar.pinnedBranchesInBar() && srcWinId === Windows.id))
  const rect = (e.target as HTMLElement).getBoundingClientRect()
  const where = getPinnedDropPos(rect, e.clientX, e.clientY, vertical, nest)
  if (!tab.pinned) return setBranchRowDst(tab, where)

  reactive.dstType = E.DropType.Tabs
  reactive.dstInPinned = where === 'inside'
  reactive.dstPin = where !== 'inside'
  reactive.dstIndex = where === 'after' ? tab.index + 1 : tab.index
  reactive.dstParentId = where === 'inside' ? tab.id : D.NOID
  // fork: the edge under a separator puts the tabs first in its group; the bottom edge of a
  // container's last tab puts them last in it
  const inBar = Sidebar.pinnedBranchesInBar()
  reactive.dstSepId = where === 'before' && tab.seps && inBar ? tab.id : D.NOID
  reactive.dstSepAt = (tab.seps?.length ?? 1) - 1
  reactive.dstEndId = where === 'after' && tab.sepEnd && inBar ? tab.id : D.NOID
  if (where !== 'inside') return

  // The panel that shows this pinned tab's branch
  const actPanel = Sidebar.panelsById[Sidebar.activePanelId]
  if (position === 'panel') reactive.dstPanelId = tab.panelId
  else reactive.dstPanelId = Utils.isTabsPanel(actPanel) ? actPanel.id : srcPanelId
}

/**
 * A row of a pinned tab's branch, drawn in the pinned list: the middle nests under it,
 * the edges put the tab beside it, or first under it when it is expanded.
 */
function setBranchRowDst(tab: T.Tab, where: 'before' | 'inside' | 'after'): void {
  reactive.dstType = E.DropType.Tabs
  reactive.dstPin = false
  reactive.dstInPinned = where === 'inside'
  reactive.dstPanelId = tab.panelId
  reactive.dstBarRowId = where === 'inside' ? D.NOID : tab.id
  reactive.dstBarEdge = where === 'inside' ? '' : where
  // fork: under a separator, or last in the container this tab ends when its branch is shut
  const shut = !tab.isParent || tab.folded
  reactive.dstSepId = where === 'before' && tab.seps ? tab.id : D.NOID
  reactive.dstSepAt = (tab.seps?.length ?? 1) - 1
  reactive.dstEndId = where === 'after' && tab.sepEnd && shut ? tab.id : D.NOID
  if (where === 'inside') {
    reactive.dstIndex = tab.index
    reactive.dstParentId = tab.id
  } else if (where === 'before') {
    reactive.dstIndex = tab.index
    reactive.dstParentId = tab.parentId
  } else if (tab.isParent && !tab.folded) {
    reactive.dstIndex = tab.index + 1
    reactive.dstParentId = tab.id
  } else {
    reactive.dstIndex = tab.index + (Tabs.getBranchLen(tab.id) ?? 0) + 1
    reactive.dstParentId = tab.parentId
  }
}

/**
 * fork: a separator row of the pinned bar. Its top edge drops before that head: first in the
 * group around it, or before the tab, outside its groups. The rest puts the tabs first in it.
 */
function setBarHeadDst(e: DragEvent, tab: T.Tab, at: number): void {
  const rect = (e.target as HTMLElement).getBoundingClientRect()
  if (e.clientY - rect.top >= dropEdge(rect.height)) return setSepDst(tab, at)
  if (at > 0) return setSepDst(tab, at - 1)
  if (tab.pinned) {
    reactive.dstType = E.DropType.Tabs
    reactive.dstPin = true
    reactive.dstInPinned = false
    reactive.dstIndex = tab.index
    reactive.dstParentId = D.NOID
    reactive.dstPanelId = tab.panelId
    reactive.dstBarRowId = D.NOID
    reactive.dstBarEdge = ''
  } else setBranchRowDst(tab, 'before')
  reactive.dstSepId = reactive.dstEndId = D.NOID
}

/** fork: a drop on a separator puts the tabs first in its group: that of the tab's head at */
function setSepDst(tab: T.Tab, at: number): void {
  reactive.dstType = E.DropType.Tabs
  reactive.dstPin = tab.pinned
  reactive.dstInPinned = false
  reactive.dstIndex = tab.index
  reactive.dstParentId = tab.pinned ? D.NOID : tab.parentId
  reactive.dstPanelId = tab.panelId
  reactive.dstSepId = tab.id
  reactive.dstSepAt = at
  reactive.dstEndId = D.NOID
  reactive.pointerLvl = tab.pinned ? 0 : tab.lvl
  // in a pinned tab's branch the row's top edge shows it, and the bar does not pin it
  reactive.dstBarRowId = tab.pinned ? D.NOID : tab.id
  reactive.dstBarEdge = tab.pinned ? '' : 'before'
}

/**
 * A pinned tab is dragged without its branch. When the drop unpins it, its branch goes with it,
 * or Tabs.move would hand its children to nobody.
 */
function withPinnedBranch(dragged: T.DragItem[]): T.DragItem[] {
  const ids = new Set<ID>()
  const out: T.DragItem[] = []
  for (const item of dragged) {
    if (ids.has(item.id)) continue
    ids.add(item.id)
    out.push(item)
    const tab = Tabs.byId[item.id]
    if (!tab?.pinned || !tab.isParent) continue
    // Right after it, so the branch lands under it
    Tabs.forEachDescendant(tab, t => {
      if (ids.has(t.id)) return
      ids.add(t.id)
      out.push({
        id: t.id,
        url: t.url,
        title: t.title,
        parentId: t.parentId,
        container: t.cookieStoreId,
        customTitle: t.customTitle,
        customColor: t.customColor,
        folded: t.folded,
      })
    })
  }
  return out
}

/**
 * A branch dropped among pinned tabs that draw their branches: only its root is pinned, the rest
 * stay normal tabs under it, as children of a pinned tab always are. Pinning them all would break
 * a section apart.
 */
function withoutPinnedBranch(dragged: T.DragItem[]): T.DragItem[] {
  const ids = new Set(dragged.map(i => i.id))
  return dragged.filter(i => !ids.has(Tabs.byId[i.id]?.parentId ?? D.NOID))
}

/** fork: a dragged tab that keeps its place at the start or end of its groups */
interface SepKept {
  tab: T.Tab
  /** its innermost head that tabs outside the drag share */
  head?: T.SepHead
  /** how many containers it ends that tabs outside the drag share */
  ends: number
}

/** fork: the tabs of dragged items that are in this window */
function draggedTabs(items: T.DragItem[]): T.Tab[] {
  return items.map(i => Tabs.byId[i.id]).filter((t): t is T.Tab => !!t)
}

/**
 * fork: a separator stays where it is when the tab under it is dragged away; it goes to the next
 * tab of its group. A drop under its own separator, or just below itself, keeps the tab first.
 * A drop just above its separator ends the group above. A container's end mark goes to the tab
 * before; a drop at its own bottom edge, or just above itself, keeps it. A group dragged whole
 * keeps its marks among the same siblings.
 */
function moveSeps(
  dragged: T.DragItem[],
  dst: T.DstPlaceInfo,
  sepDstId: ID,
  sepAt: number,
  endDstId: ID
): SepKept[] {
  const leaving = new Set(dragged.map(i => i.id))
  // tabs that stay among their siblings, and tabs that go elsewhere
  const stays: T.Tab[] = []
  const goes: T.Tab[] = []
  const kept: SepKept[] = []
  const how = new Map<ID, Tabs.HandOver>()
  // every tab from one place in the list up to another is dragged too
  const run = (from: number, to: number): boolean => {
    for (let i = from; i < to; i++) {
      let t: T.Tab | undefined = Tabs.list[i]
      while (t && !leaving.has(t.id)) t = Tabs.byId[t.parentId]
      if (!t) return false
    }
    return true
  }
  for (const item of dragged) {
    const tab = Tabs.byId[item.id]
    if (!tab || (!tab.seps && !tab.sepEnd) || leaving.has(tab.parentId)) continue
    const panelOk = tab.pinned && Settings.state.pinnedTabsPosition !== 'panel'
    const same =
      !!dst.pinned === tab.pinned &&
      (tab.pinned || dst.parentId === tab.parentId) &&
      (panelOk || dst.panelId === undefined || dst.panelId === tab.panelId)
    // a drop right below the tab and its branch, or right above it, does not move it; nor does
    // one beyond tabs that are dragged with it
    const after = tab.index + 1 + (tab.pinned ? 0 : (Tabs.getBranchLen(tab.id) ?? 0))
    const at = dst.index ?? -1
    const below = same && sepDstId === D.NOID && at >= after && run(after, at)
    const above = same && endDstId === D.NOID && at >= 0 && at <= tab.index && run(at, tab.index)
    // dropped on one of its own head rows it stays first in that group, and leaves those inside
    const keep = tab.id === sepDstId ? sepAt + 1 : 0
    const keepSep = !tab.seps || keep >= tab.seps.length || below
    const keepEnd = !tab.sepEnd || tab.id === endDstId || above
    if (below || above) {
      const shared = Tabs.sharedMarks(tab, leaving)
      kept.push({ tab, head: below ? shared.head : undefined, ends: above ? shared.ends : 0 })
    }
    if (keepSep && keepEnd) continue
    how.set(tab.id, { only: keepSep ? 'end' : keepEnd ? 'sep' : undefined, keep })
    if (same) stays.push(tab)
    else goes.push(tab)
  }
  Tabs.handOverSeps(stays, { leaving, how })
  Tabs.handOverSeps(goes, { leaving, how, leavesScope: true, keepWhole: true })
  return kept
}

/**
 * fork: tabs dropped under a separator start its group; at a container's bottom they end it.
 * Tabs dragged with a tab that kept its place go into its groups: the first takes its head,
 * the last its end marks.
 */
function takeSeps(
  dragged: T.DragItem[],
  sepDstId: ID,
  sepHead: T.SepHead | undefined,
  endDstId: ID,
  kept: SepKept[]
): void {
  const ids = new Set(dragged.map(i => i.id))
  const tops = dragged.filter(i => !ids.has(i.parentId ?? D.NOID))
  const first = Tabs.byId[tops[0]?.id ?? D.NOID]
  const last = Tabs.byId[tops[tops.length - 1]?.id ?? D.NOID]
  const holder = Tabs.byId[sepDstId]
  if (holder && first && sepHead) Tabs.takeHeads(first, holder, sepHead)
  const ender = Tabs.byId[endDstId]
  if (ender && last) Tabs.takeEnds(last, ender)
  for (const k of kept) {
    if (k.head && first) Tabs.takeHeads(first, k.tab, k.head)
    if (k.ends && last) Tabs.takeEnds(last, k.tab, k.ends)
  }
}

/**
 * fork: whether a dragged tab holds the target head or end, and another dragged tab heads a group
 * around it. An end counts only when that group goes on past it.
 */
function insideDragged(items: T.DragItem[], targetId: ID, end: boolean): boolean {
  const target = Tabs.byId[targetId]
  if (!target || !items.some(i => i.id === targetId)) return false
  return items.some(i => {
    const tab = Tabs.byId[i.id]
    if (!tab?.seps || tab === target) return false
    return tab.seps.some((_, at) => {
      const members = Tabs.sepGroupTabs(tab, at)
      return members.includes(target) && (!end || members[members.length - 1] !== target)
    })
  })
}

/** fork: which of its tab's heads a separator row is */
function sepAtOf(el: HTMLElement): number {
  return +(el.getAttribute('data-dnd-sep') ?? 0) || 0
}

/**
 * A drop that reaches the pinned tabs bar pins the tab where the bar's rows set it,
 * unless a branch row took it: that tab stays a normal tab there.
 */
export function onPinnedBarDrop(): void {
  reactive.dstType = E.DropType.Tabs
  if (!reactive.dstInPinned && reactive.dstBarRowId === D.NOID) reactive.dstPin = true
}

/** Whether the event comes from a row drawn in the pinned tabs bar */
function inPinnedBar(e: DragEvent): boolean {
  return !!(e.target as HTMLElement).closest?.('.PinnedTabsBar')
}

function isNativeTabs(event: DragEvent): boolean {
  if (!event.dataTransfer) return false
  return event.dataTransfer.types.includes('text/x-moz-text-internal')
}

function isContainerChanged(): boolean {
  // Check private container
  if (DnD.srcIncognito !== Windows.incognito) return true
  if (Windows.incognito) return false

  // Check if dst panel have dropTabCtx rule
  const dstPanel = Sidebar.panelsById[DnD.reactive.dstPanelId]
  let dstContainer
  if (Utils.isTabsPanel(dstPanel)) dstContainer = dstPanel.dropTabCtx
  if (!dstContainer) return false

  const isDstDefaultContainer = dstContainer === D.CONTAINER_ID
  const isDstContainerExists = isDstDefaultContainer || !!Containers.reactive.byId[dstContainer]
  if (!isDstContainerExists) return false

  // Preserve container for globally pinned tabs
  if (DnD.reactive.dstPin && Settings.state.pinnedTabsPosition !== 'panel') return false

  // Check tabs
  for (const item of DnD.items) {
    if (item.container !== dstContainer) return true
  }
  return false
}

export function onDragEnter(e: DragEvent): void {
  if (!(e.target as HTMLElement).getAttribute) return

  // Handle drag and drop from outside
  if (!isStarted && !e?.relatedTarget) {
    let dragInfo = DnD.dragInfo

    // Maybe there is data from another profile, try to get it
    if (!dragInfo && e.dataTransfer?.items.length) {
      const infoJSON = e.dataTransfer?.getData('application/x-sidebery-dnd')
      if (infoJSON) {
        try {
          dragInfo = JSON.parse(infoJSON) as T.DragInfo
        } catch (err) {
          Logs.err('DnD.onDragEnter: Cannot parse x-sidebery-dnd info:', err)
        }
      }

      // Remove containers info b/c it's a different profile, hence containerId
      // refers to a different container.
      if (dragInfo?.items) {
        dragInfo.items.forEach(i => (i.container = undefined))
      }
    }

    Sidebar.updateBounds()

    // From other sidebery sidebar
    if (dragInfo) {
      const dstType = getInitialDstType()
      DnD.start(dragInfo, dstType, getDstPanel(dstType, D.NOID)?.id)

      if (DnD.srcType === E.DragType.TabsPanel || DnD.srcType === E.DragType.BookmarksPanel) {
        Selection.selectNavItem(DnD.srcPanelId)
      } else {
        for (const item of DnD.items) {
          if (DnD.srcType === E.DragType.Tabs) Selection.selectTab(item.id)
          else if (DnD.srcType === E.DragType.Bookmarks) Selection.selectBookmark(item.id)
        }
      }
    }

    // Native
    else {
      const panel = Sidebar.panelsById[Sidebar.activePanelId]
      const leftOffset = panel?.leftOffset ?? 0
      DnD.start({
        x: (Sidebar.width >> 1) + leftOffset,
        y: e.clientX,
        type: E.DragType.Native,
        panelId: D.NOID,
        windowId: D.NOID,
      })
    }
  }

  const type = (e.target as HTMLElement).getAttribute('data-dnd-type')
  const id = (e.target as HTMLElement).getAttribute('data-dnd-id')

  // Leaving a pinned tab's middle: its dstIndex still pins before it
  if (DnD.reactive.dstInPinned) {
    DnD.reactive.dstInPinned = false
    DnD.reactive.dstParentId = D.NOID
  }
  DnD.reactive.dstBarRowId = D.NOID
  DnD.reactive.dstSepId = D.NOID
  DnD.reactive.dstEndId = D.NOID

  DnD.reactive.pointerHover = false

  resetPanelSwitchTimeout()
  resetSubPanelOpenTimeout()
  resetTabActivateTimeout()
  resetExpandTimeout()

  // Reset drag and drop if no type and id provided
  if (!type && !id) {
    DnD.reactive.dstType = E.DropType.Nowhere
    DnD.reactive.dstPin = false
    return
  }

  // Bookmarks sub-panel button
  if (type === 'bspb') {
    resetDragPointer()

    DnD.reactive.dstPin = false

    const panel = Sidebar.panelsById[Sidebar.activePanelId]
    if (!Utils.isTabsPanel(panel)) {
      DnD.reactive.dstType = E.DropType.Nowhere
      return
    }

    if (panel.bookmarksFolderId !== D.NOID && panel.bookmarksFolderId !== D.BKM_ROOT_ID) {
      DnD.reactive.dstParentId = panel.bookmarksFolderId
    } else {
      DnD.reactive.dstParentId = D.BKM_OTHER_ID
    }
    DnD.reactive.dstPanelId = panel.id
    DnD.reactive.dstType = E.DropType.BookmarksSubPanelBtn
    DnD.reactive.dstIndex = 0
    DnD.reactive.pointerMode = DndPointerMode.None

    // Open sub-panel
    subPanelOpenTimeout(() => Sidebar.openSubPanel(E.SubPanelType.Bookmarks, panel), 500)
  }

  // Sync sub-panel button
  if (type === 'sspb') {
    resetDragPointer()

    DnD.reactive.dstPin = false
    DnD.reactive.dstParentId = D.NOID

    const panel = Sidebar.panelsById[Sidebar.activePanelId]
    if (!Utils.isTabsPanel(panel)) {
      DnD.reactive.dstType = E.DropType.Nowhere
      return
    }

    DnD.reactive.dstType = E.DropType.SyncSubPanelBtn
    DnD.reactive.dstIndex = 0
    DnD.reactive.pointerMode = DndPointerMode.None
  }

  if (type === 'nav-item' && id) {
    DnD.reactive.dstPin = false
    DnD.reactive.dstParentId = D.NOID

    // Open hidden panels bar
    if (id === 'hidden_panels_btn') {
      DnD.reactive.dstType = E.DropType.Nowhere
      DnD.reactive.dstPanelId = D.NOID
      if (!Sidebar.reactive.hiddenPanelsPopup) {
        panelSwitchTimeout(() => Sidebar.openHiddenPanelsPopup(), 250)
      }
    }

    // Select nav element
    else {
      if (Sidebar.reactive.hiddenPanelsPopup) Sidebar.reactive.hiddenPanelsPopup = false

      const panel = Sidebar.panelsById[id]
      const isTabsPanel = Utils.isTabsPanel(panel)
      const isBookmarksPanel = Utils.isBookmarksPanel(panel)
      const isSyncPanel = Utils.isSyncPanel(panel)
      if (isTabsPanel) DnD.reactive.dstType = E.DropType.TabsPanel
      else if (isBookmarksPanel) DnD.reactive.dstType = E.DropType.BookmarksPanel
      else if (isSyncPanel) DnD.reactive.dstType = E.DropType.SyncPanel
      else DnD.reactive.dstType = E.DropType.NavItem

      if (panel) {
        DnD.reactive.dstPanelId = panel.id ?? D.NOID
      } else {
        if (id === 'add_tp') DnD.reactive.dstPanelId = id
      }
      DnD.reactive.dstIndex = Sidebar.reactive.nav.indexOf(id)

      const srcIsNav =
        DnD.srcType === E.DragType.NavItem ||
        DnD.srcType === E.DragType.TabsPanel ||
        DnD.srcType === E.DragType.BookmarksPanel

      if (!srcIsNav && (isTabsPanel || isBookmarksPanel)) {
        panelSwitchTimeout(() => Sidebar.switchToPanel(id), 750)
      }
    }
  }

  // Select hidden panel
  if (type === 'hidden-panel' && id) {
    DnD.reactive.dstType = E.DropType.TabsPanel
    DnD.reactive.dstPanelId = id
    DnD.reactive.dstIndex = Sidebar.reactive.nav.indexOf(id)
  }

  // Close hidden panels bar
  if (type === 'hidden-layer') {
    if (DnD.reactive.dstPanelId !== D.NOID && Sidebar.reactive.hiddenPanelsPopup) {
      Sidebar.closeHiddenPanelsPopup(true)
    }
  }

  if (type === 'pinned-bar') {
    const isPinnedTabsGlobal = Settings.state.pinnedTabsPosition !== 'panel'
    DnD.reactive.dstPin = true
    DnD.reactive.dstPanelId = id ?? D.NOID
    if (isPinnedTabsGlobal) {
      const pinnedTabsLen = Tabs.pinned.length
      const lastPinnedTab = Tabs.list[pinnedTabsLen - 1]
      DnD.reactive.dstIndex = pinnedTabsLen
      DnD.reactive.dstPanelId = lastPinnedTab?.panelId ?? D.NOID
    } else {
      const panel = Sidebar.panelsById[DnD.reactive.dstPanelId]
      if (Utils.isTabsPanel(panel) && panel.pinnedTabs.length) {
        const lastTab = panel.pinnedTabs[panel.pinnedTabs.length - 1]
        if (lastTab) DnD.reactive.dstIndex = lastTab.index + 1
      }
    }
  }

  // fork: a drop on a separator puts the tabs first in its group
  if (type === 'separator' && id) {
    const tab = Tabs.byId[id]
    const at = sepAtOf(e.target as HTMLElement)
    if (tab && inPinnedBar(e)) setBarHeadDst(e, tab, at)
    else if (tab) setSepDst(tab, at)
  }

  if (type === 'tab' && id) {
    if (Sidebar.reactive.hiddenPanelsPopup) Sidebar.reactive.hiddenPanelsPopup = false
    const tab = Tabs.byId[id]
    if (!tab) return
    DnD.reactive.dstType = E.DropType.Tabs
    DnD.reactive.dstPin = tab.pinned
    if (tab.pinned || inPinnedBar(e)) setPinnedTabDst(e, tab)
    else DnD.reactive.dstPanelId = tab.panelId

    if (Settings.state.dndTabAct && tab.pinned) {
      const delay = assertTabActivateMod(e) ? 0 : Settings.state.dndTabActDelay
      tabActivateTimeout(() => browser.tabs.update(tab.id, { active: true }), delay)
    }
  }

  if (type === 'bookmark' && id) {
    if (Sidebar.reactive.hiddenPanelsPopup) Sidebar.reactive.hiddenPanelsPopup = false
    const bookmark = Bookmarks.byId.get(id)
    if (!bookmark) return

    let dstPanel
    if (Sidebar.subPanelActive) dstPanel = Sidebar.subPanels.bookmarks
    else dstPanel = Sidebar.panelsById[Sidebar.activePanelId]

    const panelId = dstPanel?.id
    DnD.reactive.dstType = E.DropType.Bookmarks
    DnD.reactive.dstPanelId = panelId ?? D.NOID
    DnD.reactive.dstPin = false
  }
}

export function onDragLeave(e: DragEvent): void {
  if (e?.relatedTarget) return

  if (Sidebar.reactive.hiddenPanelsPopup) Sidebar.reactive.hiddenPanelsPopup = false
  Selection.resetSelection()
  resetDragPointer()
  reset()
}

function onPointerEnter(e: DragEvent): void {
  resetTabActivateTimeout()

  if (DnD.reactive.pointerMode !== DndPointerMode.Inside) return

  let panel
  if (Sidebar.subPanelActive) panel = Sidebar.subPanels.bookmarks
  else panel = Sidebar.panelsById[DnD.reactive.dstPanelId]

  const isTabs = Utils.isTabsPanel(panel)
  const isBookmarks = Utils.isBookmarksPanel(panel)

  if (isTabs) {
    if (Settings.state.dndExp === 'pointer') {
      const delay = assertExpandMod(e) ? 0 : Settings.state.dndExpDelay
      const tab = Tabs.byId[DnD.reactive.dstParentId]
      if (!tab || !tab.isParent) return
      if (delay !== 0) DnD.reactive.pointerHover = true
      expandTimeout(() => {
        DnD.reactive.pointerHover = false
        DnD.reactive.pointerExpanding = true
        Tabs.toggleBranch(tab.id)
        Sidebar.updatePanelBoundsDebounced(128)
      }, delay)
    }
    return
  }

  if (isBookmarks) {
    if (Settings.state.dndExp === 'pointer') {
      const delay = assertExpandMod(e) ? 0 : Settings.state.dndExpDelay
      const bookmark = Bookmarks.byId.get(DnD.reactive.dstParentId)
      const isParent = !!bookmark?.children?.length
      if (!bookmark || !isParent) return
      if (delay !== 0) DnD.reactive.pointerHover = true
      expandTimeout(() => {
        DnD.reactive.pointerHover = false
        DnD.reactive.pointerExpanding = true
        Bookmarks.toggleBranch(bookmark.id, Sidebar.activePanelId)
        Sidebar.updatePanelBoundsDebounced(128)
      }, delay)
    }
    return
  }
}

const pointers: Map<ID, HTMLElement> = new Map()
export function initPointer(el: HTMLElement | null, panelId: ID): void {
  if (!el) return Logs.err('Drag and Drop: No pointer element')
  pointers.set(panelId, el)
}

let pointerEl: HTMLElement | null = null
export function setActivePointer(panelId: ID) {
  const el = pointers.get(panelId)
  if (el) pointerEl = el
  else pointerEl = null
}

/** fork: the frame of a drop that nests under a tab takes the place of the tab's row */
function frameDropRow(slot: T.ItemBounds): void {
  if (!pointerEl || slot.type !== E.ItemBoundsType.Tab) return
  const body = Tabs.byId[slot.id]?.el?.querySelector('.body')
  if (!body) return
  const row = body.getBoundingClientRect()
  const left = row.left - pointerEl.getBoundingClientRect().left
  pointerEl.style.setProperty('--drop-x', `${left}px`)
  pointerEl.style.setProperty('--drop-w', `${row.width}px`)
  pointerEl.style.setProperty('--drop-h', `${row.height}px`)
}

export function updatePointerLeftPosition(left: number): void {
  DnD.reactive.pointerLeft = left
}

export function onPointerExpanded(): void {
  DnD.reactive.pointerExpanding = false
}

let xLock = false
let yLock = false
let pointerPos = 0
let dropLvlOffset = 0
let prevDropLvlOffset = 0
let dropPos = 0
let inPointerArea = false
const prevEventKeys = { alt: false, ctrl: false, shift: false }
const path: T.ItemBounds[] = []
export function onDragMove(e: DragEvent): void {
  if (!isStarted) return

  // The pinned bar lies outside the panel's drop area (its pointer hides there): its rows set their own target
  const target = e.target as HTMLElement
  if (target.getAttribute?.('data-dnd-type') === 'tab') {
    const tab = Tabs.byId[target.getAttribute('data-dnd-id') ?? D.NOID]
    if (tab && (tab.pinned || inPinnedBar(e))) setPinnedTabDst(e, tab)
  }
  if (target.getAttribute?.('data-dnd-type') === 'separator' && inPinnedBar(e)) {
    const tab = Tabs.byId[target.getAttribute('data-dnd-id') ?? D.NOID]
    if (tab) setBarHeadDst(e, tab, sepAtOf(target))
  }

  if (!pointerEl) return
  if (Sidebar.reactive.hiddenPanelsPopup) return

  let panel
  if (
    Sidebar.subPanelActive &&
    Sidebar.subPanelType === E.SubPanelType.Bookmarks &&
    Sidebar.subPanels.bookmarks
  ) {
    panel = Sidebar.subPanels.bookmarks
  } else {
    panel = Sidebar.panelsById[Sidebar.activePanelId]
  }
  if (!panel || !panel.scrollEl) return

  const altKeyChanged = prevEventKeys.alt !== e.altKey
  const shiftKeyChanged = prevEventKeys.shift !== e.shiftKey
  const ctrlKeyChanged = prevEventKeys.ctrl !== e.ctrlKey
  const eventKeyChanged = altKeyChanged || shiftKeyChanged || ctrlKeyChanged
  prevEventKeys.alt = e.altKey
  prevEventKeys.shift = e.shiftKey
  prevEventKeys.ctrl = e.ctrlKey

  // Skip keyup event
  if (
    (altKeyChanged && !e.altKey) ||
    (shiftKeyChanged && !e.shiftKey) ||
    (ctrlKeyChanged && !e.ctrlKey)
  ) {
    return
  }

  // Reenter on target element if alt/shift/ctrl key was pressed
  if (eventKeyChanged && (xLock || yLock)) onDragEnter(e)

  const boundsLen = panel.bounds?.length ?? 0
  const bounds = panel.bounds
  const scroll = panel.scrollEl.scrollTop ?? 0
  const panelTopOffset = panel.topOffset ?? 0
  const panelRightOffset = panel.rightOffset ?? 0
  const panelBottomOffset = panel.bottomOffset ?? 0
  const y = e.clientY - panelTopOffset + scroll
  const x = e.clientX - (panel.leftOffset ?? 0)

  // Hide pointer if cursor out of drop area
  if (!yLock && (e.clientY < panelTopOffset || e.clientY > panelBottomOffset)) {
    DnD.reactive.pointerMode = DndPointerMode.None
    yLock = true
    return
  }
  if (
    yLock &&
    e.clientY > panelTopOffset &&
    e.clientY < panelBottomOffset &&
    DnD.reactive.pointerMode === DndPointerMode.None
  ) {
    yLock = false
    if (!xLock) {
      pointerPos--
      DnD.reactive.pointerMode = DndPointerMode.Between
    }
  }
  if (!xLock && (x < 0 || e.clientX > panelRightOffset)) {
    DnD.reactive.pointerMode = DndPointerMode.None
    xLock = true
    return
  }
  if (
    xLock &&
    x > 0 &&
    e.clientX < panelRightOffset &&
    DnD.reactive.pointerMode === DndPointerMode.None
  ) {
    xLock = false
    if (!yLock) {
      pointerPos--
      DnD.reactive.pointerMode = DndPointerMode.Between
    }
  }

  if (xLock || yLock) return

  dropLvlOffset = ~~((e.clientX - DnD.startX) / 12)
  const lvlChanged = prevDropLvlOffset !== dropLvlOffset
  prevDropLvlOffset = dropLvlOffset

  // Entering in the pointer aria
  if (x > 0 && x < 32 && (!inPointerArea || eventKeyChanged)) {
    inPointerArea = true
    onPointerEnter(e)
    return
  } else if (x > 32 && inPointerArea) {
    inPointerArea = false
    DnD.reactive.pointerHover = false
    pointerPos--
    resetExpandTimeout()
  }

  // fork: a separator row in the panel puts the tabs first in its group
  const sepTab = target.getAttribute?.('data-dnd-type') === 'separator' && !inPinnedBar(e)
  const head = sepTab ? Tabs.byId[target.getAttribute('data-dnd-id') ?? D.NOID] : undefined
  // Its top edge drops before that head: first in the group around it, or before the tab,
  // outside its groups, where the slots below put it
  const headRect = head && target.getBoundingClientRect()
  const above = !!headRect && e.clientY - headRect.top < dropEdge(headRect.height)
  const at = head ? sepAtOf(target) : 0
  if (head && (!above || at > 0)) {
    setSepDst(head, above ? at - 1 : at)
    dropPos = target.offsetTop + (above ? 0 : target.offsetHeight) - 12
    if (pointerPos !== dropPos) {
      resetTabActivateTimeout()
      pointerPos = dropPos
      pointerEl.style.transform = `translateY(${pointerPos}px)`
      DnD.reactive.pointerMode = DndPointerMode.Between
    }
    return
  }
  if (!inPinnedBar(e)) DnD.reactive.dstSepId = DnD.reactive.dstEndId = D.NOID

  // Empty
  if (boundsLen === 0) {
    dropPos = -12
    if (pointerPos !== dropPos) {
      pointerPos = dropPos
      pointerEl.style.transform = `translateY(${pointerPos}px)`
      DnD.reactive.pointerMode = DndPointerMode.Between
      DnD.reactive.pointerLvl = 0
      const activePanel = Sidebar.panelsById[Sidebar.activePanelId]
      DnD.reactive.dstIndex = Utils.isTabsPanel(activePanel) ? activePanel.startTabIndex : -1
      DnD.reactive.dstParentId = -1
    }
    return
  }

  // End
  if (y > bounds[boundsLen - 1].bottom) {
    const slot = bounds[boundsLen - 1]
    dropPos = slot.end - 12
    if (lvlChanged || pointerPos !== dropPos) {
      resetTabActivateTimeout()
      pointerPos = dropPos
      pointerEl.style.transform = `translateY(${pointerPos}px)`
      DnD.reactive.pointerMode = DndPointerMode.Between
      DnD.reactive.pointerLvl = dropLvlOffset < 0 ? slot.lvl + dropLvlOffset : slot.lvl
      DnD.reactive.dstIndex = slot.folded ? -1 : slot.index + 1
      // A pinned tab's children sit at lvl 0: below them is outside its branch, as between them
      const pinParent = slot.type === E.ItemBoundsType.Tab && Tabs.byId[slot.parent]?.pinned
      DnD.reactive.dstParentId = pinParent ? D.NOID : slot.parent
    }
    // fork: the last row's own bottom keeps the tabs in the container it ends
    if (y < slot.end) DnD.reactive.dstEndId = Tabs.boxEndBefore(DnD.reactive.dstParentId, slot.id)

    return
  }

  for (let prevSlot, slot, i = 0; i < boundsLen; i++) {
    prevSlot = bounds[i - 1]
    slot = bounds[i]

    if (y > slot.end) path[slot.lvl] = slot

    // Skip slots outside the target range if lvl was not changed.
    // Target range:
    // ...
    // - prevSlot-center
    // - prevSlot-bottom <-- start of the target range (inclusive)
    // - slot-start/prevSlot-end
    // - slot-top
    // - slot-center
    // - slot-bottom     <-- end of the target range (exclusive)
    // - nextSlot-start/slot-end
    // - nextSlot-top
    // ...
    if (!lvlChanged && (y < prevSlot?.bottom || y >= slot.bottom)) continue

    // fork: the top edge of a tab under separator rows puts the tabs first in its innermost group
    const edge = slot.in ? y < slot.top : y < slot.center
    const holder = slot.row !== undefined && y >= slot.row && edge ? Tabs.byId[slot.id] : undefined
    if (holder?.seps?.length && slot.type === E.ItemBoundsType.Tab) {
      setSepDst(holder, holder.seps.length - 1)
      dropPos = (slot.row ?? slot.start) - 12
      if (pointerPos !== dropPos) {
        resetTabActivateTimeout()
        pointerPos = dropPos
        pointerEl.style.transform = `translateY(${pointerPos}px)`
        DnD.reactive.pointerMode = DndPointerMode.Between
      }
      break
    }

    // Between (before)
    if (slot.in ? y < slot.top : y < slot.center) {
      if (i === 0) dropPos = -12
      else dropPos = slot.start - 12
      if (lvlChanged || pointerPos !== dropPos) {
        resetTabActivateTimeout()
        pointerPos = dropPos
        pointerEl.style.transform = `translateY(${pointerPos}px)`
        if (!prevSlot) {
          DnD.reactive.pointerLvl = 0
          DnD.reactive.pointerMode = DndPointerMode.Between
          DnD.reactive.dstIndex = slot.index
          DnD.reactive.dstParentId = -1
          break
        }

        const slotIsTab = slot.type === E.ItemBoundsType.Tab

        const node = slotIsTab ? Tabs.byId[slot.id] : Bookmarks.byId.get(slot.id)
        const prevNode = slotIsTab ? Tabs.byId[prevSlot.id] : Bookmarks.byId.get(prevSlot.id)

        if (prevNode?.sel && node?.sel) DnD.reactive.pointerMode = DndPointerMode.None
        else DnD.reactive.pointerMode = DndPointerMode.Between

        // First child
        if (prevSlot.id === slot.parent) {
          DnD.reactive.pointerLvl = prevSlot.lvl + 1
          DnD.reactive.dstIndex = slot.index
          DnD.reactive.dstParentId = slot.parent
        }

        // or Second-Last child in group
        else {
          let lvl = prevSlot.lvl
          if (prevSlot.lvl > slot.lvl && lvlChanged && dropLvlOffset < 0) {
            lvl = prevSlot.lvl + dropLvlOffset
            if (lvl > prevSlot.lvl) lvl = prevSlot.lvl
            if (lvl < slot.lvl) lvl = slot.lvl
          }

          const parentSlot = path[lvl - 1]

          let index = -1
          if (DnD.reactive.dstType === E.DropType.Tabs) index = slot.index
          if (DnD.reactive.dstType === E.DropType.Bookmarks) {
            if (prevSlot.lvl === slot.lvl) index = prevSlot.index + 1
            else if (lvl === slot.lvl) index = slot.index
          }

          DnD.reactive.pointerLvl = lvl
          DnD.reactive.dstIndex = index
          DnD.reactive.dstParentId = parentSlot?.id ?? D.NOID
        }
      }
      // fork: the bottom of a container's last row keeps the tabs in it; the next row's top does not
      if (slot.type === E.ItemBoundsType.Tab && prevSlot) {
        const end = y < prevSlot.end && Tabs.boxEndBefore(DnD.reactive.dstParentId, prevSlot.id)
        DnD.reactive.dstEndId = end || D.NOID
      }
      break
    }

    // Inside
    if (slot.in && y < slot.bottom) {
      dropPos = slot.center - 12
      if (pointerPos !== dropPos || eventKeyChanged) {
        pointerPos = dropPos
        pointerEl.style.transform = `translateY(${pointerPos}px)`

        if (Selection.includes(slot.id)) DnD.reactive.pointerMode = DndPointerMode.None
        else DnD.reactive.pointerMode = DndPointerMode.Inside
        frameDropRow(slot)
        DnD.reactive.pointerLvl = slot.lvl + 1
        DnD.reactive.dstIndex = -1
        DnD.reactive.dstParentId = slot.id

        // Entering in the pointer aria
        if (x < 32 && Settings.state.dndExp === 'pointer') {
          onPointerEnter(e)
          break
        }

        // Pointer inside tab - activate / expand
        if (DnD.reactive.dstType === E.DropType.Tabs) {
          const targetId = slot.id
          if (Settings.state.dndTabAct) {
            const delay = assertTabActivateMod(e) ? 0 : Settings.state.dndTabActDelay
            tabActivateTimeout(() => browser.tabs.update(targetId, { active: true }), delay)
          }
          if (Settings.state.dndExp === 'hover') {
            const delay = assertExpandMod(e) ? 0 : Settings.state.dndExpDelay
            expandTimeout(() => {
              Tabs.toggleBranch(targetId)
              Sidebar.updatePanelBoundsDebounced(128)
            }, delay)
          }
        }

        // Pointer inside bookmark - expand
        if (DnD.reactive.dstType === E.DropType.Bookmarks) {
          const targetId = slot.id
          const bookmark = Bookmarks.byId.get(targetId)
          const isParent = !!bookmark?.children?.length
          if (isParent && Settings.state.dndExp === 'hover') {
            const delay = assertExpandMod(e) ? 0 : Settings.state.dndExpDelay
            expandTimeout(() => {
              Bookmarks.toggleBranch(targetId, Sidebar.activePanelId)
              Sidebar.updatePanelBoundsDebounced(128)
            }, delay)
          }
        }
      }
      break
    }
  }

  // Auto-scroll (needed if scrollbar-width: none)
  const locOffset = y - scroll
  if (locOffset < D.PRE_SCROLL) {
    panel.scrollEl.scrollTop = scroll - (D.PRE_SCROLL - locOffset)
  } else if (locOffset > panel.scrollEl.offsetHeight - D.PRE_SCROLL) {
    panel.scrollEl.scrollTop = scroll + (locOffset - (panel.scrollEl.offsetHeight - D.PRE_SCROLL))
  }
}

let droppedRecentlyTimeout: number | undefined

/**
 * Drop event handler
 */
export async function onDrop(e: DragEvent): Promise<void> {
  droppedRecently = true
  clearTimeout(droppedRecentlyTimeout)
  droppedRecentlyTimeout = setTimeout(() => {
    droppedRecently = false
  }, 100)

  if (e.ctrlKey) dropMode = 'copy'

  // Handle native firefox tabs
  if (isNativeTabs(e)) {
    const result = await Utils.parseDragEvent(e, Windows.lastFocusedId)
    if (result?.matchedNativeTabs?.length) {
      if (result.matchedNativeTabs?.length) {
        const firstTab = result.matchedNativeTabs[0]
        srcWinId = firstTab.windowId
        srcIncognito = firstTab.incognito
        srcIndex = firstTab.index
        srcPanelId = D.NOID
        srcPin = firstTab.pinned
        srcType = E.DragType.Tabs
        items = result.matchedNativeTabs.map(tab => {
          return {
            id: tab.id,
            container: tab.cookieStoreId,
            pinned: tab.pinned,
            title: tab.title,
            url: tab.url,
          }
        })
      }
    }
  }

  let srcT = DnD.srcType
  let dstT = DnD.reactive.dstType
  const fromTabs = srcT === E.DragType.Tabs
  let toTabs = dstT === E.DropType.Tabs
  const fromTabsPanel = srcT === E.DragType.TabsPanel
  let toTabsPanel = dstT === E.DropType.TabsPanel
  let fromBookmarks = srcT === E.DragType.Bookmarks
  const toBookmarks = dstT === E.DropType.Bookmarks
  const fromBookmarksPanel = srcT === E.DragType.BookmarksPanel
  let toBookmarksPanel =
    dstT === E.DropType.BookmarksPanel || dstT === E.DropType.BookmarksSubPanelBtn
  const toSync = dstT === E.DropType.SyncSubPanelBtn || dstT === E.DropType.SyncPanel
  const fromNav = srcT === E.DragType.NavItem
  let toNav = dstT === E.DropType.NavItem
  const fromNewTabBar = srcT === E.DragType.NewTab
  const fromHistory = srcT === E.DragType.History
  const bookmarksWasUnloaded = !Bookmarks.tree.length

  const src = getSrcInfo()
  const dst = getDstInfo()
  const sepDstId = DnD.reactive.dstSepId
  const sepAt = DnD.reactive.dstSepAt
  const endDstId = DnD.reactive.dstEndId
  const unpins = srcT === E.DragType.Tabs && toTabs && dst.pinned === false
  const dndItems = unpins && srcWinId === Windows.id ? withPinnedBranch(DnD.items) : DnD.items

  if (Sidebar.reactive.hiddenPanelsPopup) Sidebar.closeHiddenPanelsPopup()
  if ((toTabs && !DnD.reactive.dstPin && !DnD.reactive.dstInPinned) || toBookmarks) {
    if (toTabs && Sidebar.subPanelActive && Sidebar.subPanels.bookmarks) {
      dstT = E.DropType.BookmarksPanel
      toTabs = false
      toBookmarksPanel = true
      dst.panelId = Sidebar.subPanels.bookmarks.id
    } else {
      dst.panelId = Sidebar.activePanelId
    }
    applyLvlOffset(DnD.reactive.pointerLvl, dst)
  }

  const copyMode = DnD.dropMode === 'copy'
  const inThisWindow = srcWinId === Windows.id
  const srcNavIndex = DnD.srcIndex
  const reopenNeeded = isContainerChanged()

  // fork: before the first wait. Another selection or drag can start while the browser still
  // answers this drop, and a reset at the end took its target away.
  resetDragInfo()
  resetDragPointer()
  DnD.resetOther()
  DnD.reset()
  Selection.resetSelection()

  // Check if it's a native bookmark
  if (srcT === E.DragType.Native) {
    fromBookmarks = await extractBookmarksFromNativeEvent(e, dndItems)
    if (fromBookmarks) srcT = E.DragType.Bookmarks
  }

  // fork: nor into a group, or onto its end, that a group headed by another dragged tab holds
  const innerSep = insideDragged(dndItems, sepDstId, false)
  const innerEnd = insideDragged(dndItems, endDstId, true)

  // Stop if dst parent is included in dragged items
  if ((dst.parentId !== -1 && dndItems.some(i => i.id === dst.parentId)) || innerSep || innerEnd) {
    return
  }

  // From new tab bar to tabs
  if (fromNewTabBar && toTabs) {
    const item = dndItems[0]
    dst.containerId = item.container ?? D.CONTAINER_ID
    const newTabConf: T.ItemInfo = { id: D.NOID, url: item.url ?? 'about:newtab', active: true }
    await Tabs.open([newTabConf], dst)
  }

  // To new tabs panel
  let tabsPanelsSaveNeeded = false
  let newTabPanel
  if (dst.panelId === 'add_tp' && (fromTabs || fromBookmarks)) {
    newTabPanel = Sidebar.createTabsPanel({ color: Utils.getRandomFrom(D.COLOR_NAMES) })
    const index = Sidebar.getIndexForNewTabsPanel(true)
    Sidebar.addPanel(index, newTabPanel)
    Sidebar.recalcPanels()
    Sidebar.recalcTabsPanels()
    dst.panelId = newTabPanel.id
    dst.index = newTabPanel.nextTabIndex
    dstT = E.DropType.TabsPanel
    toNav = false
    toTabsPanel = true
    tabsPanelsSaveNeeded = true
  }

  // Get index when dropping to bookmarks panel
  if (toTabsPanel && !fromTabsPanel && !fromBookmarksPanel && !fromNav) {
    dst.index = getDstIndexInside(dstT, dst)
    dst.inside = true
  }

  // Prepare bookmarks
  if (toBookmarks || toBookmarksPanel) {
    const prepareResult = await Bookmarks.prepareBookmarks()
    if (!prepareResult) return Logs.warn('onDrop: bookmarks not prepared')
  }

  // Get index and set folder when dropping to bookmarks panel
  let setTabsPanelFolder = false
  if (toBookmarksPanel && !fromTabsPanel && !fromBookmarksPanel && !fromNav) {
    const dstPanel = getDstPanel(dstT, dst.panelId ?? D.NOID)
    if (!dstPanel) return

    dst.inside = true

    if (Utils.isBookmarksPanel(dstPanel)) {
      const existedFolder = Bookmarks.byId.get(dstPanel.rootId)
      dst.parentId = existedFolder ? dstPanel.rootId : D.BKM_OTHER_ID
      dst.index = getDstIndexInside(dstT, dst)
    } else if (Utils.isTabsPanel(dstPanel)) {
      let parentId
      if (
        dstPanel.bookmarksFolderId !== D.NOID &&
        dstPanel.bookmarksFolderId !== D.BKM_ROOT_ID &&
        Bookmarks.byId.has(dstPanel.bookmarksFolderId)
      ) {
        parentId = dstPanel.bookmarksFolderId
      } else {
        parentId = D.BKM_OTHER_ID
        setTabsPanelFolder = true
      }
      dst.parentId = parentId
      dst.index = getDstIndexInside(dstT, dst)
    }
  }

  // Tabs to tabs
  if ((fromTabs && toTabs) || (fromTabs && toTabsPanel) || (fromTabsPanel && toTabs)) {
    const pinsTree = dst.pinned && Sidebar.pinnedBranchesInBar() && !Settings.state.pinnedAutoGroup
    const moved = pinsTree ? withoutPinnedBranch(dndItems) : dndItems
    if (copyMode) await Tabs.open(dndItems, dst)
    else if (reopenNeeded) await Tabs.reopen(dndItems, dst)
    else if (!inThisWindow) await Tabs.move(moved, src, dst)
    else {
      // fork: marks and tabs change in one go: a drop that comes meanwhile waits for its turn
      await Tabs.inTurn(dst, async () => {
        // the head of the separator row the drop aimed at, before any head changes its tab
        const sepHead = Tabs.byId[sepDstId]?.seps?.[sepAt]
        const groupsNote = Tabs.noteGroups(draggedTabs(dndItems))
        const sepKept = moveSeps(dndItems, dst, sepDstId, sepAt, endDstId)
        dst.sepsDone = true
        const answered = Tabs.moveInWindow(moved, dst)
        takeSeps(dndItems, sepDstId, sepHead, endDstId, sepKept)
        // a tab dropped into a group it was not in takes its color
        Tabs.colorJoined(groupsNote)
        await answered
      })
    }
  }

  // Tabs to bookmarks
  if (
    (fromTabs && toBookmarks) ||
    (fromTabs && toBookmarksPanel) ||
    (fromTabsPanel && toBookmarks)
  ) {
    const panel = Sidebar.panelsById[dst.panelId ?? D.NOID]
    const toRemove = Settings.state.dndMoveTabs && dndItems.map(t => t.id)

    if (setTabsPanelFolder && Utils.isTabsPanel(panel)) {
      const result = await setFolderForTabsPanel(panel, dst)
      if (!result) return
    }

    // Recheck dst index if bookmarks was unloaded
    if (dst.index === 0 && bookmarksWasUnloaded && toBookmarksPanel) {
      const parent = Bookmarks.byId.get(dst.parentId ?? D.NOID)
      if (parent?.children?.length) dst.index = parent.children.length
    }

    await Bookmarks.createFrom(dndItems, dst)

    if (toRemove && !copyMode) Tabs.removeTabs(toRemove, true)
  }

  // Tabs to Sync
  if (fromTabs && toSync) {
    const ids = dndItems.map(t => t.id)
    TabsSync.sync(ids)
  }

  // Bookmarks to tabs
  if (
    (fromBookmarks && toTabs) ||
    (fromBookmarks && toTabsPanel) ||
    (fromBookmarksPanel && toTabs)
  ) {
    const ids = dndItems.map(i => i.id)
    let ok = true

    const panel = Sidebar.panelsById[dst.panelId ?? D.NOID]
    if (dst.index === -1 && Utils.isTabsPanel(panel)) {
      dst.index = panel.nextTabIndex
    }

    try {
      await Bookmarks.open(ids, dst)
    } catch (err) {
      ok = false
      Logs.err('onDrop: Cannot open bookmark[s]', err)

      if (newTabPanel) {
        Sidebar.removePanel(newTabPanel.id, { tabsMode: 'close' })
      }
    }

    if (ok && Settings.state.dndMoveBookmarks && !copyMode) {
      Bookmarks.removeBookmarks(ids, { noNotif: true, noWarn: true })
    }

    if (newTabPanel) {
      Sidebar.activatePanel(newTabPanel.id)
    }
  }

  // Bookmarks to bookmarks
  if (fromBookmarks && toBookmarks) {
    let dstPanel
    if (Sidebar.subPanelActive && Sidebar.subPanelType === E.SubPanelType.Bookmarks) {
      dstPanel = Sidebar.subPanels.bookmarks
    } else {
      dstPanel = Sidebar.panelsById[Sidebar.activePanelId]
    }

    if (Utils.isBookmarksPanel(dstPanel) && dstPanel.viewMode === 'tree') {
      if (copyMode) Bookmarks.createFrom(dndItems, dst)
      else {
        const ids = dndItems.map(i => i.id)
        Bookmarks.move(ids, dst)
      }
    }
  }

  // History to tabs
  if ((fromHistory && toTabs) || (fromHistory && toTabsPanel)) {
    Tabs.open(dndItems, dst)
  }

  // NavItem to NavItem
  if (
    (fromTabsPanel || fromBookmarksPanel || fromNav) &&
    (toTabsPanel || toBookmarksPanel || toNav)
  ) {
    Sidebar.moveNavItem(srcNavIndex, dst.index ?? 0)
  }

  // Native to tabs
  if (srcT === E.DragType.Native && (toTabs || toTabsPanel)) {
    Tabs.createFromDragEvent(e, dst)
  }

  // Native to bookmarks
  if (srcT === E.DragType.Native && (toBookmarks || toBookmarksPanel)) {
    Bookmarks.createFromDragEvent(e, dst)
  }

  if (tabsPanelsSaveNeeded) Sidebar.saveSidebar()
}

async function extractBookmarksFromNativeEvent(
  e: DragEvent,
  items: T.ItemInfo[]
): Promise<boolean> {
  if (!e.dataTransfer?.items) return false
  if (items.length) return false

  let xMozPlaceItem
  for (const item of e.dataTransfer.items) {
    if (item.type === 'text/x-moz-place') xMozPlaceItem = item
  }

  if (xMozPlaceItem) {
    if (!Permissions.bookmarks) return false

    const value = await Utils.getStringFromDragItem(xMozPlaceItem)
    let placeInfo
    try {
      placeInfo = JSON.parse(value)
    } catch {
      return false
    }

    if (!Bookmarks.tree.length) await Bookmarks.load()

    if (placeInfo.type === 'text/x-moz-place-container') {
      const folder = Bookmarks.byId.get(placeInfo.itemGuid)
      if (!folder) return false

      items.push({ id: folder.id, title: folder.title, parentId: folder.parentId })
      items.push(...Bookmarks.convertTreeToDragItems(folder.id))
      return true
    } else if (placeInfo.type === 'text/x-moz-place') {
      items.push({
        id: placeInfo.itemGuid,
        url: placeInfo.url,
        title: placeInfo.title,
      })
      return true
    }
  }

  return false
}

async function setFolderForTabsPanel(panel: T.Panel, dst: T.DstPlaceInfo) {
  if (!Utils.isTabsPanel(panel)) return true
  if (Bookmarks.byId.has(panel.bookmarksFolderId)) return true

  const result = await Bookmarks.openBookmarksPopup({
    title: translate('popup.bookmarks.set_folder_for_tabs_panel'),
    name: panel.name,
    nameField: true,
    location: D.BKM_MENU_ID,
    locationField: true,
    locationTree: true,
    controls: [{ label: 'btn.save' }],
  })

  if (result && Bookmarks.byId.has(result.location ?? D.NOID)) {
    const parentId = result.location ?? D.NOID
    const parent = Bookmarks.byId.get(parentId)
    const index = parent?.children?.length ?? 0
    if (parent && result.name) {
      let rootFolder
      try {
        rootFolder = await browser.bookmarks.create({
          type: 'folder',
          title: result.name.trim(),
          parentId: parentId,
          index,
        })
      } catch (err) {
        Logs.err('DnD.onDrop: Cannot set folder for tabs panel', err)
      }
      if (rootFolder) {
        panel.bookmarksFolderId = rootFolder.id
        Sidebar.saveSidebar()

        dst.parentId = rootFolder.id
        dst.index = 0

        return true
      }
    }
  }
}

let resetOtherTimeout: number | undefined
export function resetOther(): void {
  clearTimeout(resetOtherTimeout)
  resetOtherTimeout = setTimeout(() => {
    IPC.broadcast({ dstType: E.InstanceType.sidebar, action: 'stopDrag' })
  }, 150)
}

export function onExternalStop() {
  DnD.resetDragInfo()
  DnD.reset()
}

let dragEndedRecentlyTimeout: number | undefined

export async function onDragEnd(e: DragEvent): Promise<void> {
  dragEndedRecently = true
  clearTimeout(dragEndedRecentlyTimeout)
  dragEndedRecentlyTimeout = setTimeout(() => {
    dragEndedRecently = false
  }, 100)

  const info = DnD.dragInfo

  resetDragInfo()
  resetDragPointer()
  DnD.resetOther()
  let mode = DnD.dropMode
  if (isStarted) DnD.reset()
  Selection.resetSelection()

  if (e.ctrlKey) mode = 'copy'

  const droppedOutside = e.x < 0 || e.x > Sidebar.width || e.y < 0 || e.y > Sidebar.height

  // Drop to new window
  drop_new_win: if (
    // Dropped outside (although there is a bug with incorrect coordinates on fast dnd that trigger
    // opening new window when cursor is over the sidebar)
    droppedOutside &&
    // It's configured to open a new window on dropping outside
    Settings.state.dndOutside === 'win' &&
    // If the drop effect is 'none', otherwise it was consumed by another drop target
    // and creating a new window will be non-intuitive
    e.dataTransfer?.dropEffect === 'none' &&
    // Drag info is set
    info &&
    // The last bastion against the mis-triggered new window - check time between drag start/end
    Date.now() - lastDragStartTime > Settings.state.dndOutsideThresholdTimeout
  ) {
    const fromTabs = info.type === E.DragType.Tabs
    const fromTabsPanel = info.type === E.DragType.TabsPanel
    const fromBookmarks = info.type === E.DragType.Bookmarks
    const fromBookmarksPanel = info.type === E.DragType.BookmarksPanel

    if (fromTabs && info.items?.length) {
      const dst = { windowId: D.NEWID, incognito: Windows.incognito, panelId: info.panelId }
      if (mode === 'copy') Tabs.open(info.items, dst)
      else Tabs.move(info.items, {}, dst)
    }

    if (fromTabsPanel && info.items?.length) {
      const dst = { windowId: D.NEWID, incognito: Windows.incognito, panelId: info.panelId }
      if (mode === 'copy') Tabs.open(info.items, dst)
      else Tabs.move(info.items, {}, dst)
    }

    if (fromBookmarks && info.items?.length) {
      Bookmarks.openInNewWindow(info.items.map(i => i.id))
    }

    if (fromBookmarksPanel && info.items?.length) {
      const panelId = info.items[0]?.id ?? D.NOID
      const panel = Sidebar.panelsById[panelId]
      if (!Utils.isBookmarksPanel(panel)) break drop_new_win

      if (!Bookmarks.tree.length) await Bookmarks.load()

      const rootFolder = Bookmarks.byId.get(panel.rootId)
      if (!rootFolder || !rootFolder.children?.length) break drop_new_win

      Bookmarks.openInNewWindow(rootFolder.children.map(n => n.id))
    }
  }

  // Update succession of active tab
  const successionExclude = Tabs.detachingTabIds.size ? [...Tabs.detachingTabIds] : undefined
  Tabs.updateSuccessionDebounced(0, successionExclude)
}

export function broadcastDragInfo(info: T.DragInfo) {
  DnD.setDragInfo(info)
  IPC.broadcast({
    dstType: E.InstanceType.sidebar,
    action: 'setDragInfo',
    arg: info,
  })
}

export function setDragInfo(info: T.DragInfo) {
  dragInfo = info
}

export function resetDragInfo() {
  dragInfo = null
}
