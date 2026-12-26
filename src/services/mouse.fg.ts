import { ItemBoundsType, SubPanelType, WheelDirection } from 'src/enums'
import { NOID, PRE_SCROLL } from 'src/defaults'
import * as Utils from 'src/utils'
import type { Panel, Tab, TabsPanel } from 'src/types'
import * as Settings from 'src/services/settings'
import * as Selection from 'src/services/selection.fg'
import * as Menu from 'src/services/menu.fg'
import * as Sidebar from 'src/services/sidebar.fg'
import * as Tabs from 'src/services/tabs.fg'
import * as DnD from 'src/services/drag-and-drop.fg'
import * as Preview from 'src/services/tabs.fg.preview'
import * as Search from 'src/services/search.fg'

import * as Mouse from 'src/services/mouse.fg'

export type ResizingMode = 'x' | 'y' | null

export let multiSelectionMode = false
export let resizing = null as ResizingMode
export let longClickApplied = false
export let mouseIn = false
export const setMouseInState = (s: boolean) => {
  mouseIn = s
  if (!mouseIn && !DnD.isStarted && Tabs.tabsWithLockedHeight.size) Tabs.unlockTabsHeight()
}

export let x = 0
export let y = 0

type TargetType =
  | 'sidebar'
  | 'nav'
  | 'hiddenPanel'
  | 'panel'
  | 'tab'
  | 'tab.expand'
  | 'tab.audio'
  | 'tab.close'
  | 'tab.new'
  | 'bookmark'
  | 'history'
  | 'download'
  | 'menu.option'
  | 'closedTab'
  | 'closedTab.branch'
  | 'sync.tab'
type ResizingCallback = (start: number, delta: number) => void
type LongClickTargetType = 'tab' | 'bookmark' | 'panel'

let startY = 0

export let multiSelectionStartId: ID | null = null
let multiSelectionButton = -1
let multiSelectionStartY = 0
/** fork: what a middle press does to the rows it is dragged over, and to its own row as a click */
let multiSelectionAction: Tabs.MiddleAction | null = null
let multiSelectionClick: (() => void) | undefined

let targetType: TargetType | null = null
let targetId: ID | undefined
let ctxTargetType: TargetType | null = null
let ctxTargetId: ID | undefined

export function setTarget(type: TargetType, id?: ID): void {
  targetType = type
  targetId = id
  ctxTargetType = type
  ctxTargetId = id
  longClickApplied = false
}

export function resetTarget(): void {
  targetType = null
  targetId = undefined
  if (Mouse.resizing) stopResizing()
}

export function resetCtxTarget() {
  ctxTargetType = null
  ctxTargetId = undefined
}

export function isTarget(type: TargetType, id?: ID): boolean {
  if (id !== undefined) return id === targetId && targetType === type
  else return targetType === type
}

export function isCtxTarget(type: TargetType, id?: ID): boolean {
  if (id !== undefined) return id === ctxTargetId && ctxTargetType === type
  else return ctxTargetType === type
}

export function onMouseMove(e: MouseEvent): void {
  x = e.clientX
  y = e.clientY

  if (Mouse.resizing) {
    if (Mouse.resizing === 'x') {
      if (resizingStart === -1) resizingStart = e.clientX
      resizingDelta = e.clientX - resizingStart
    }
    if (Mouse.resizing === 'y') {
      if (resizingStart === -1) resizingStart = e.clientY
      resizingDelta = e.clientY - resizingStart
    }
    if (resizingCallback) resizingCallback(resizingStart, resizingDelta)
    return
  }

  // Update position of external preview popup
  if (
    Preview.state.status === Preview.Status.Open &&
    Preview.state.mode !== Preview.Mode.InSidebar &&
    Settings.state.previewTabsFollowMouse
  ) {
    Preview.setPPreviewPosition(e.clientY)
    return
  }

  if (multiSelectionStartId === null) return
  // fork: the button came up outside the sidebar, so the drag is over
  if (!e.buttons) return void stopMultiSelection()

  // Setup multi-selection
  if (!Mouse.multiSelectionMode && Math.abs(e.clientY - multiSelectionStartY) > 5) {
    let activePanel
    if (Sidebar.subPanelType === SubPanelType.Bookmarks && Sidebar.subPanels.bookmarks) {
      activePanel = Sidebar.subPanels.bookmarks
    } else {
      activePanel = Sidebar.panelsById[Sidebar.activePanelId]
    }
    if (!activePanel) return

    Menu.close()
    Selection.resetSelection()
    multiSelectionMode = true
    const tab = Tabs.byId[multiSelectionStartId]
    if (tab) markRow(tab, true)
    else Selection.select(multiSelectionStartId)
    Sidebar.updateBounds()
    stopLongClick()

    const scroll = activePanel.scrollEl?.scrollTop || 0
    startY = multiSelectionStartY - activePanel.topOffset + scroll
    // fork: a drag from the pinned bar enters the panel at its first visible row
    if (overBar(activePanel, multiSelectionStartY)) startY = firstRowY(activePanel, scroll)

    // Close tab preview
    if (Settings.state.previewTabs) Preview.closePreview()
  }

  if (Mouse.multiSelectionMode) {
    let activePanel
    if (Sidebar.subPanelType === SubPanelType.Bookmarks && Sidebar.subPanels.bookmarks) {
      activePanel = Sidebar.subPanels.bookmarks
    } else {
      activePanel = Sidebar.panelsById[Sidebar.activePanelId]
    }
    if (!activePanel || !activePanel.scrollEl) return

    const scroll = activePanel.scrollEl?.scrollTop || 0
    let y = e.clientY - activePanel.topOffset + scroll
    // fork: over the pinned bar the panel's part stops at its first visible row; a drag that stays
    // in the bar takes no panel row. Neither one, nor a drag from the bar, scrolls the panel up.
    const inBar = overBar(activePanel, e.clientY)
    const fromBar = overBar(activePanel, multiSelectionStartY)
    if (inBar) y = Math.min(startY, firstRowY(activePanel, scroll))
    const topY = inBar && fromBar ? -1 : Math.min(startY, y)
    const bottomY = inBar && fromBar ? -1 : Math.max(startY, y)

    if (y - scroll < PRE_SCROLL) {
      if (!inBar && !fromBar) activePanel.scrollEl.scrollTop = scroll - 15
    } else if (y - scroll > activePanel.scrollEl.offsetHeight - PRE_SCROLL) {
      activePanel.scrollEl.scrollTop = scroll + 15
    }

    for (const slot of activePanel.bounds) {
      const inside = slot.end >= topY && slot.start + 1 <= bottomY
      if (slot.type === ItemBoundsType.Tab) {
        const tab = Tabs.byId[slot.id]
        if (tab) markRow(tab, inside && takesRow(tab))
      } else if (slot.type === ItemBoundsType.Bookmarks && inside !== Selection.includes(slot.id)) {
        if (inside) Selection.selectBookmark(slot.id)
        else Selection.deselectBookmark(slot.id)
      }
    }

    if (Utils.isTabsPanel(activePanel)) {
      selectBarRows(activePanel, startY + activePanel.topOffset - scroll, e.clientY)
    }
  }
}

/**
 * fork: whether the drag may take this row. One that closes takes no row that a middle click does
 * not close. A right drag keeps to pinned or to unpinned rows, as the menu does.
 */
function takesRow(tab: Tab): boolean {
  if (multiSelectionButton === 1) {
    return multiSelectionAction !== 'close' || Tabs.middleAction(tab) === 'close'
  }
  const start = Tabs.byId[multiSelectionStartId ?? NOID]
  return !start || start.pinned === tab.pinned
}

/** fork: the tabs a row stands for: a folded parent and its branch, a section head's only to unload */
function rowIds(tab: Tab): ID[] {
  const unloads = multiSelectionAction !== null && multiSelectionAction !== 'close'
  const whole = tab.isParent && tab.folded && !Search.active && (!tab.pinned || unloads)
  return whole ? Tabs.getBranch(tab).map(t => t.id) : [tab.id]
}

function markRow(tab: Tab, inside: boolean): void {
  if (inside === Selection.includes(tab.id)) return
  // selectTabs, as selectTab refuses to mix pinned and unpinned tabs
  if (inside) Selection.selectTabs(rowIds(tab))
  else for (const id of rowIds(tab)) Selection.deselectTab(id)
}

/** fork: is this client y above the panel's list, over the pinned bar that draws sections */
function overBar(panel: Panel, clientY: number): boolean {
  return Utils.isTabsPanel(panel) && Sidebar.pinnedBranchesInBar() && clientY < panel.topOffset
}

/** fork: a content y just inside the first panel row that is fully in sight */
function firstRowY(panel: Panel, scroll: number): number {
  return (panel.bounds.find(b => b.start >= scroll - 1)?.start ?? scroll) + 1
}

/**
 * fork: the rows of the pinned bar are not in the panel's bounds, so a drag compares them on
 * screen. A drag that starts in the bar starts at that row, wherever the panel scrolled.
 */
function selectBarRows(panel: TabsPanel, startClientY: number, clientY: number): void {
  if (!Sidebar.pinnedBranchesInBar()) return
  const start = Tabs.byId[multiSelectionStartId ?? NOID]
  let fromY = startClientY
  if (start?.el && Tabs.inBar(start)) {
    const r = start.el.getBoundingClientRect()
    fromY = (r.top + r.bottom) / 2
  }
  const top = Math.min(fromY, clientY)
  const bottom = Math.max(fromY, clientY)

  let bar: DOMRect | undefined
  for (const id of Tabs.barTabIds(panel)) {
    const tab = Tabs.byId[id]
    if (!tab?.el?.isConnected) continue
    bar ??= tab.el.closest('.PinnedTabsBar')?.getBoundingClientRect()
    const r = tab.el.getBoundingClientRect()
    let inside = takesRow(tab) && r.bottom >= top && r.top + 1 <= bottom
    // a row scrolled out of the bar lies behind the panel's rows
    if (bar && (r.bottom <= bar.top || r.top >= bar.bottom)) inside = false
    // a section head outside a container closes only where the drag starts or ends
    if (inside && multiSelectionAction === 'close' && tab.pinned && !Tabs.middleAsPinned(tab)) {
      inside = tab === start || (r.top <= clientY && clientY <= r.bottom)
    }
    markRow(tab, inside)
  }
}

let longClickTimeout: number | undefined
export function startLongClick(e: MouseEvent, cb: (e: MouseEvent) => boolean): void {
  clearTimeout(longClickTimeout)
  longClickTimeout = setTimeout(() => {
    // Close tab preview
    if (Settings.state.previewTabs) Preview.closePreview()

    if (DnD.isStarted) return

    longClickApplied = true
    longClickTimeout = undefined

    const actionIsTriggered = cb(e)
    if (actionIsTriggered) clickLock = true
  }, Settings.state.longClickDelay)
}

export function stopLongClick(): void {
  clearTimeout(longClickTimeout)
  clickLock = false
}

let clickLock = false
export function isLocked(): boolean {
  return clickLock
}

export function resetClickLock(delay = 0): void {
  if (!clickLock) return
  if (delay) setTimeout(() => (clickLock = false), delay)
  else clickLock = false
}

export function startMultiSelection(
  e: MouseEvent,
  id: ID,
  action: Tabs.MiddleAction | null = null,
  click?: () => void
): void {
  if (Settings.state.ctxMenuNative && e.button === 2) return

  multiSelectionStartId = id
  multiSelectionStartY = e.clientY
  multiSelectionButton = e.button
  multiSelectionAction = action
  multiSelectionClick = click
}

export function stopMultiSelection(): void {
  // fork: what a middle drag marked goes with it, pinned and unpinned rows alike
  if (multiSelectionAction !== null) Selection.resetSelection()
  multiSelectionAction = null
  multiSelectionClick = undefined
  multiSelectionStartId = null
  multiSelectionMode = false
  multiSelectionStartY = 0
}

/**
 * fork: the middle button came up. A drag that took no other row is a click on the row it
 * started on. A drag that unloads closes its tabs when all of them are unloaded already.
 */
export function endMiddlePress(): void {
  const action = multiSelectionAction
  const click = multiSelectionClick
  const start = Tabs.byId[multiSelectionStartId ?? NOID]
  const ids = multiSelectionMode ? Selection.ids() : []
  const own = start ? rowIds(start) : []
  stopMultiSelection()
  // the press did something else, or nothing
  if (action === null) return
  if (ids.every(id => own.includes(id))) click?.()
  else if (action === 'close') Tabs.removeTabs(ids)
  else Tabs.discardOrCloseTabs(ids)
}

let resizingStart = -1
let resizingDelta = -1
let resizingCallback: ResizingCallback | null = null
let resizingEndCallback: ResizingCallback | null = null
export function startResizing(
  mode: ResizingMode,
  callback: ResizingCallback,
  endCallback: ResizingCallback
): void {
  resizing = mode
  resizingEndCallback = endCallback
  resizingCallback = callback
}

export function stopResizing(): void {
  if (resizingEndCallback) {
    resizingEndCallback(resizingStart, resizingDelta)
    resizingEndCallback = null
  }
  resizingCallback = null
  resizing = null
  resizingStart = -1
  resizingDelta = -1
}

/**
 * Returns the MouseWheel event listener. Callback will be called
 * when threshold of target direction will be exceeded.
 */
export function getWheelDebouncer(
  direction: WheelDirection,
  cb: (e: WheelEvent) => void
): (e: WheelEvent) => void {
  if (!Settings.state.wheelThreshold) return cb

  let stopTimeout: number | undefined
  let first = true
  let delta = 0
  let deltaBuf = 0

  return (e: WheelEvent) => {
    // Keep values in the callback so they can update with settings on the fly
    let threshold = 0
    let accumulation = true
    if (direction === WheelDirection.Vertical) {
      threshold = Settings.state.wheelThresholdY
      accumulation = Settings.state.wheelAccumulationY
    } else {
      threshold = Settings.state.wheelThresholdX
      accumulation = Settings.state.wheelAccumulationX
    }

    clearTimeout(stopTimeout)
    stopTimeout = setTimeout(() => {
      if (accumulation) {
        deltaBuf = 0
        first = true
      } else {
        delta = 0
      }
      stopTimeout = undefined
    }, 500)

    if (wheelYIsBlocked && direction === WheelDirection.Vertical) return
    if (wheelXIsBlocked && direction === WheelDirection.Horizontal) return

    // The value of e.deltaX/Y depend on whether e.deltaMode was accessed or not.
    // If we access e.deltaX/Y before e.deltaMode we get `px`, otherwise it might be
    // `line` or `px` which in its turn depend on whether the element is overflowed or
    // not (which is probably a different Firefox bug, TODO: check and report it).
    // https://bugzilla.mozilla.org/show_bug.cgi?id=1814084
    delta = direction === WheelDirection.Vertical ? e.deltaY : e.deltaX

    if (e.deltaMode !== 0) return cb(e)

    if (accumulation) {
      if (!first && delta) deltaBuf += delta
      else first = false
    } else {
      deltaBuf = delta
    }

    if (deltaBuf > threshold || deltaBuf < -threshold) {
      if (accumulation) {
        deltaBuf = 0
      } else {
        delta = 0
      }
      cb(e)
    } else {
      e.preventDefault()
    }
  }
}

let wheelXIsBlocked = false
let blockWheelXTimeout: number | undefined
let wheelYIsBlocked = false
let blockWheelYTimeout: number | undefined
/**
 * Block the wheel events for wheel debouncer (Mouse.getWheelDebouncer)
 */
export function blockWheel(direction?: WheelDirection): void {
  if (direction === undefined || direction === WheelDirection.Vertical) {
    wheelYIsBlocked = true
    clearTimeout(blockWheelYTimeout)
    blockWheelYTimeout = setTimeout(() => {
      wheelYIsBlocked = false
    }, 500)
  }
  if (direction === undefined || direction === WheelDirection.Horizontal) {
    wheelXIsBlocked = true
    clearTimeout(blockWheelXTimeout)
    blockWheelXTimeout = setTimeout(() => {
      wheelXIsBlocked = false
    }, 500)
  }
}
