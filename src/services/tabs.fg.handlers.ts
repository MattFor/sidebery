import { NativeTab, Tab, TabsPanel, RemovedTabInfo, TabSessionData } from 'src/types'
import { LoadSrc, TabStatus } from 'src/enums'
import * as D from 'src/defaults'
import * as Utils from 'src/utils'
import * as Logs from 'src/services/logs'
import * as Windows from 'src/services/windows.fg'
import * as Menu from 'src/services/menu.fg'
import * as Selection from 'src/services/selection.fg'
import * as Settings from 'src/services/settings'
import * as Sidebar from 'src/services/sidebar.fg'
import * as Favicons from 'src/services/favicons.fg'
import * as DnD from 'src/services/drag-and-drop.fg'
import * as Tabs from 'src/services/tabs.fg'
import * as IPPC from 'src/services/ippc.addon'
import * as Preview from 'src/services/tabs.fg.preview'
import * as Search from 'src/services/search.fg'
import * as Containers from 'src/services/containers'
import * as Mouse from 'src/services/mouse.fg'
import * as Popups from 'src/services/popups.fg'
import * as Links from 'src/services/links'
import * as Info from 'src/services/info.fg'

const EXT_HOST = browser.runtime.getURL('').slice(16)
const URL_HOST_PATH_RE = /^([a-z0-9-]{1,63}\.)+\w+(:\d+)?\/[A-Za-z0-9-._~:/?#[\]%@!$&'()*+,;=]*$/
const NEWTAB_URL = browser.extension.inIncognitoContext ? 'about:privatebrowsing' : 'about:newtab'

export let listenersAreSet = false
export function setupTabsListeners(): void {
  if (!Sidebar.hasTabs) return

  // prettier-ignore
  const updProps: browser.tabs.UpdateProp[] = [
    'audible', 'discarded', 'favIconUrl', 'splitViewId', 'hidden',
    'mutedInfo', 'pinned', 'status', 'title', 'url',
  ]
  if (Info.ffVersionLowerThan('149')) {
    Utils.rmFromArray(updProps, 'splitViewId')
  }

  browser.tabs.onCreated.addListener(onTabCreated)
  browser.tabs.onUpdated.addListener(onTabUpdated, { properties: updProps })
  browser.tabs.onRemoved.addListener(onTabRemoved)
  browser.tabs.onMoved.addListener(onTabMoved)
  browser.tabs.onDetached.addListener(onTabDetached)
  browser.tabs.onAttached.addListener(onTabAttached)
  browser.tabs.onActivated.addListener(onTabActivated)
  listenersAreSet = true
}

export function resetTabsListeners(): void {
  browser.tabs.onCreated.removeListener(onTabCreated)
  browser.tabs.onUpdated.removeListener(onTabUpdated)
  browser.tabs.onRemoved.removeListener(onTabRemoved)
  browser.tabs.onMoved.removeListener(onTabMoved)
  browser.tabs.onDetached.removeListener(onTabDetached)
  browser.tabs.onAttached.removeListener(onTabAttached)
  browser.tabs.onActivated.removeListener(onTabActivated)
  movedParentBranches.clear()
  listenersAreSet = false
}

/** fork: tab events are held back, or a new tab still waits for its place */
export function changesPending(): boolean {
  return _ignoreMoveEvents || !!maybeRestoredTabsDataQuerying || newTabMoveInProgress
}

interface MovedParentBranch {
  time: number
  childIds: ID[]
  folded: boolean
}
const movedParentBranches = new Map<ID, MovedParentBranch>()

function rememberMovedParentBranch(tabId: ID, childIds: ID[], folded: boolean): void {
  movedParentBranches.set(tabId, { time: Date.now(), childIds, folded })
}

function consumeMovedParentBranch(tabId: ID): MovedParentBranch | undefined {
  const entry = movedParentBranches.get(tabId)
  if (!entry) return
  movedParentBranches.delete(tabId)
  if (entry.time + 1000 <= Date.now()) return
  return entry
}

let waitForOtherReopenedTabsTimeout: number | undefined
let waitForOtherReopenedTabsBuffer: Tab[] | null = null
let waitForOtherReopenedTabsCheckLen = 0
let waitForOtherReopenedTabsBufferRelease = false
function waitForOtherReopenedTabs(tab: Tab): void {
  if (!waitForOtherReopenedTabsBuffer) waitForOtherReopenedTabsBuffer = []
  waitForOtherReopenedTabsBuffer.push(tab)
  waitForOtherReopenedTabsCheckLen++

  // Get session data of probably reopened tab
  // to check if it was actually reopened
  browser.sessions
    .getTabValue<TabSessionData>(tab.id, 'data')
    .then(data => {
      tab.reopened = !!data

      // It's too late
      if (!waitForOtherReopenedTabsBuffer) return

      waitForOtherReopenedTabsCheckLen--
      if (waitForOtherReopenedTabsCheckLen <= 0) {
        clearTimeout(waitForOtherReopenedTabsTimeout)
        releaseReopenedTabsBuffer()
      }
    })
    .catch(err => {
      Logs.err('Tabs.waitForOtherReopenedTabs: Cannot get tab data from session:', err)
    })

  // Set the time limit for this waiting, because when re-opening lots of tabs
  // the browser.sessions.getTabValue getting too slow.
  clearTimeout(waitForOtherReopenedTabsTimeout)
  waitForOtherReopenedTabsTimeout = setTimeout(() => {
    releaseReopenedTabsBuffer()
  }, 80)
}
function releaseReopenedTabsBuffer(): void {
  if (!waitForOtherReopenedTabsBuffer) return
  waitForOtherReopenedTabsBufferRelease = true
  waitForOtherReopenedTabsBuffer.sort((a, b) => a.index - b.index)
  waitForOtherReopenedTabsBuffer.forEach(tab => onTabCreated(tab))
  waitForOtherReopenedTabsBuffer = null
  waitForOtherReopenedTabsBufferRelease = false
  waitForOtherReopenedTabsCheckLen = 0

  Tabs.deferredEventHandling.forEach(cb => cb())
  Tabs.clearDeferredEventHandling()
}

const SESSION_RESTORE_MIN_TABS_COUNT = 2
let checkingIfSessionRestoringTimeout: number | undefined
let prevSRCheckTimestamp = 0
let maybeRestoredTabs = null as Tab[] | null
let maybeRestoredTabsDataQuerying = null as Promise<TabSessionData | undefined>[] | null
// fork: a move or pin that came while the check ran and was dropped
let missedInRestoreCheck = false
// fork: the parents of the tabs a batch removes, updated once the batch's last tab is gone
const removedParentIds = new Set<ID>()
function checkIfSessionIsRestoring(newTab: Tab) {
  const srCheckTimestamp = performance.now()
  let srCheckTimeDif = 0
  if (prevSRCheckTimestamp !== 0) srCheckTimeDif = srCheckTimestamp - prevSRCheckTimestamp
  prevSRCheckTimestamp = srCheckTimestamp

  // Collect suspect tabs
  if (!maybeRestoredTabs) maybeRestoredTabs = [newTab]
  else maybeRestoredTabs.push(newTab)

  // Start getting tabs session data only if there are enough tabs
  if (
    !maybeRestoredTabsDataQuerying &&
    maybeRestoredTabs &&
    maybeRestoredTabs.length >= SESSION_RESTORE_MIN_TABS_COUNT
  ) {
    Popups.openProcessingTabsPopup()

    cancelDeferredMovingOfNewTabs()

    Tabs.cancelCachingTabsData()
    Tabs.cancelSavingTabData()

    maybeRestoredTabsDataQuerying = maybeRestoredTabs.map(t => {
      return browser.sessions
        .getTabValue<TabSessionData | undefined>(t.id, 'data')
        .catch(() => undefined)
    })
  }

  // or continue to get tab session data;
  else if (maybeRestoredTabsDataQuerying) {
    const dataQuerying = browser.sessions.getTabValue<TabSessionData | undefined>(newTab.id, 'data')
    maybeRestoredTabsDataQuerying.push(dataQuerying.catch(() => undefined))
  }

  // Set the promise for awaiting a session restore detection
  if (maybeRestoredTabsDataQuerying) {
    newTab.checkingSessionRestore = new Promise(ok => {
      newTab.resolveSessionRestoreDetection = ok
    })
  }

  clearTimeout(checkingIfSessionRestoringTimeout)
  checkingIfSessionRestoringTimeout = setTimeout(async () => {
    if (
      maybeRestoredTabs &&
      maybeRestoredTabs.length >= SESSION_RESTORE_MIN_TABS_COUNT &&
      maybeRestoredTabsDataQuerying
    ) {
      let tabsSessionData: (TabSessionData | undefined)[] | undefined
      try {
        tabsSessionData = (await Promise.all(maybeRestoredTabsDataQuerying)) ?? []
      } catch (err) {
        Logs.err('Tabs.checkIfSessionIsRestoring: Cannot get tabs data from session:', err)
        tabsSessionData = []
      }

      tryToRestoreTabsStateFromSessionData(maybeRestoredTabs, tabsSessionData)
    } else {
      // It's not a session restore, resolve the promises
      maybeRestoredTabs?.forEach(t => t.resolveSessionRestoreDetection?.(false))
    }

    maybeRestoredTabs = null
    prevSRCheckTimestamp = 0
    maybeRestoredTabsDataQuerying = null
  }, 250 + srCheckTimeDif)
}

async function tryToRestoreTabsStateFromSessionData(
  tabs: Tab[],
  sData: (TabSessionData | undefined)[]
) {
  Logs.info('Tabs.tryToRestoreTabsStateFromSessionData', tabs.length, sData.length)

  // Check if there is enough session data
  const tabsWithSessionDataLen = sData.filter(d => !!d).length
  if (tabsWithSessionDataLen < SESSION_RESTORE_MIN_TABS_COUNT) {
    Logs.warn('Tabs.tryToRestoreTabsStateFromSessionData: Not enough session data')

    // Restart deferred tabs moving to sort all new tabs, not just
    // the last one in case of two opened tabs b/c the first deferred
    // moving was canceled in checkIfSessionIsRestoring fn.
    handleNewTabMove()

    // It's not a session restore, resolve the promises
    tabs?.forEach(t => t.resolveSessionRestoreDetection?.(false))

    Popups.closeProcessingTabsPopup()

    // fork: the tabs were added as they were opened, so what the check dropped is missing.
    // ponytail: reinitTabs loads the tree from tabsDataCache, which can lag a burst of new tabs;
    // reload with LoadSrc.SessionOnly instead if nesting made in that second gets lost
    if (missedInRestoreCheck) Tabs.reinitTabs()
    missedInRestoreCheck = false
    return
  }
  missedInRestoreCheck = false

  // It's a session restore, resolve the session restore detection promises
  tabs.forEach(t => t.resolveSessionRestoreDetection?.(true))

  // Show popup about restoring the tabs
  Popups.openProcessingTabsPopup()

  // Unload tabs
  Tabs.unload()

  // ReSave restored session data
  const resavingSessionData = []
  for (let data, tab, i = 0; i < tabs.length; i++) {
    tab = tabs[i]
    data = sData[i]
    if (!tab || !data) continue

    const saving = browser.sessions.setTabValue(tab.id, 'data', data).catch(err => {
      Logs.warn('Tabs.tryToRestoreTabsStateFromSessionData: Cannot resave session data:', err)
    })
    resavingSessionData.push(saving)
  }
  await Promise.all(resavingSessionData)

  // Load tabs
  await Tabs.load(LoadSrc.SessionOnly)

  // Wait for the browser to render sidebery tabs calmly
  await Utils.sleep(100)

  // Close popup
  Popups.closeProcessingTabsPopup()
}

async function onTabCreated(nativeTab: NativeTab, attached?: boolean) {
  if (nativeTab.windowId !== Windows.id) return
  Tabs.checkSync()
  if (!Tabs.ready || Tabs.sorting) {
    Tabs.deferredEventHandling.push(() => onTabCreated(nativeTab))
    return
  }
  if (Tabs.ignoreTabsEvents) return
  if (Tabs.tabsReinitializing) return Tabs.reinitTabs()
  if (Tabs.byId[nativeTab.id]) {
    Logs.warn('Tabs.onTabCreated: Already added', nativeTab.id)
    return Tabs.reinitTabs()
  }

  // Logs.info('Tabs.onTabCreated:', nativeTab.id, nativeTab.index, nativeTab.url, nativeTab.title)

  // fork: a tab that another extension opens in the background leaves the selection as it is
  if (nativeTab.active) {
    Menu.close()
    Selection.resetSelection()
  }

  let panel, index, reopenedTabInfo, reopenedTabPanel, createGroup, autoGroupTab
  let endsOf: ID | undefined
  const initialOpenerId = nativeTab.openerTabId
  const initialOpener = Tabs.byId[nativeTab.openerTabId ?? -1]
  const tab = Tabs.mutateNativeTabToSideberyTab(nativeTab)
  const isSplt =
    tab.active &&
    tab.splitViewId !== undefined &&
    tab.splitViewId !== browser.tabs.SPLIT_VIEW_ID_NONE &&
    tab.url === 'about:blank' &&
    tab.title === 'about:opentabs'

  // Stop if multiple tabs were open and data querying is started
  let notSessionRestore
  if (maybeRestoredTabsDataQuerying) {
    checkIfSessionIsRestoring(tab)
    if (tab.checkingSessionRestore) {
      const sessionRestoreIsDetected = await tab.checkingSessionRestore
      tab.checkingSessionRestore = undefined
      tab.resolveSessionRestoreDetection = undefined
      if (sessionRestoreIsDetected) return
      notSessionRestore = true
    }
  }

  // Check if opener tab is pinned
  if (Settings.state.pinnedAutoGroup && initialOpener?.pinned && Settings.state.tabsTree) {
    autoGroupTab = Tabs.findGroupTabBoundToPinnedTab(initialOpener)
    if (autoGroupTab) {
      tab.openerTabId = autoGroupTab.id
      tab.autoGroupped = true
    } else {
      createGroup = true
    }
  }

  // Check if tab is reopened
  if (Tabs.removedTabs.length && !tab.discarded && tab.reopened !== false && !attached && !isSplt) {
    const prevPosIndex = Tabs.removedTabs.findIndex(t => t.title === tab.title)
    reopenedTabInfo = Tabs.removedTabs[prevPosIndex]
    if (reopenedTabInfo) {
      // And here attouched tabs...
      if (!waitForOtherReopenedTabsBufferRelease) {
        waitForOtherReopenedTabs(tab)
        return
      }

      // fork: the answer came too late to tell. A tab a link opened only shares the closed
      // tab's title ("New Tab" at first): it is a new one and goes under its opener.
      if (initialOpener && tab.reopened !== true) {
        reopenedTabInfo = undefined
      } else {
        Tabs.removedTabs.splice(prevPosIndex, 1)
        reopenedTabPanel = Sidebar.panelsById[reopenedTabInfo.panelId]
      }
    }
  }

  // Predefined props
  const props = Tabs.newTabPropsByIndex.get(tab.index)
  if (props) {
    Tabs.newTabPropsByIndex.delete(tab.index)

    panel = Sidebar.panelsById[props.panelId]
    if (!Utils.isTabsPanel(panel)) {
      const prevTab = Tabs.list[tab.index - 1]
      if (prevTab && !prevTab.pinned && prevTab.panelId !== D.NOID) {
        panel = Sidebar.panelsById[prevTab.panelId] as TabsPanel
      } else {
        panel = Sidebar.panels.find(p => Utils.isTabsPanel(p)) as TabsPanel
      }
    }
    index = tab.index
    if (panel) {
      if (index > panel.nextTabIndex) index = panel.nextTabIndex
      else if (index < panel.startTabIndex) index = panel.startTabIndex
    }
    tab.openerTabId = props.parentId
    endsOf = props.endsOf

    if (props.unread !== undefined) tab.unread = props.unread
    if (props.customColor) tab.reactive.customColor = tab.customColor = props.customColor
    if (props.customTitle) {
      tab.customTitle = props.customTitle
      Tabs.renderTitle(tab)
    }

    // Handle tab reopening
    if (props.reopenedTab) {
      if (props.reopenedTab.reopening) props.reopenedTab.reopening.newId = tab.id
      else props.reopenedTab.reopening = { newId: tab.id }
    }
  }

  // Restore previous position of reopened tab
  else if (reopenedTabInfo && Utils.isTabsPanel(reopenedTabPanel)) {
    // Temporarily place new reopened tabs to the end of panel
    panel = reopenedTabPanel
    index = reopenedTabPanel.nextTabIndex

    for (const rmTab of Tabs.removedTabs) {
      if (rmTab.parentId === reopenedTabInfo.id) rmTab.parentId = tab.id
    }

    const parentTab = Tabs.byId[reopenedTabInfo.parentId]
    const nextTab = Tabs.list[tab.index]

    // Parent tab exists
    if (parentTab) {
      // Find the end index of branch
      // fork: the branch of a pinned tab stands anywhere in the panel, not right after it
      const last = Tabs.getBranch(parentTab).pop() as Tab
      const branchEndIndex = last.pinned ? panel.nextTabIndex : last.index + 1
      const branchLvl = parentTab.pinned ? 0 : parentTab.lvl + 1

      // Old index is ok in branch
      if (
        Math.max(parentTab.index + 1, panel.startTabIndex) <= tab.index &&
        tab.index <= (parentTab.pinned ? panel.nextTabIndex : branchEndIndex) &&
        (!nextTab || (nextTab.panelId === panel.id && nextTab.lvl <= branchLvl))
      ) {
        index = tab.index
      }

      // Move to the end of branch
      else {
        index = branchEndIndex
      }

      tab.openerTabId = reopenedTabInfo.parentId
    }

    // Parent tab doesn't exist
    else {
      // Old index is ok
      const pinnedIndexOk = tab.pinned && tab.index <= panel.startTabIndex
      const unpinnedIndexOk =
        !tab.pinned &&
        (!nextTab || (nextTab.panelId === panel.id && nextTab.lvl === 0)) &&
        tab.index >= panel.startTabIndex &&
        tab.index <= panel.nextTabIndex
      if (pinnedIndexOk || unpinnedIndexOk) {
        index = tab.index
      }

      // or move as configured for new tabs
      else {
        index = Tabs.getIndexForNewTab(panel, tab)
      }
    }
  }

  // Do not move split view tab chooser
  else if (isSplt) {
    // Get panel
    panel = Tabs.getPanelForNewTab(tab)
    if (!panel) return Logs.err('Cannot handle splitInit tab: Cannot find target panel')

    index = tab.index
    const prevTab = Tabs.list[index - 1]
    if (prevTab) {
      tab.openerTabId = prevTab.parentId
      // Outdent the branch
      if (prevTab.isParent) {
        for (const t of Tabs.getBranch(prevTab)) {
          if (t.parentId === prevTab.id) t.parentId = prevTab.parentId
          t.lvl--
          t.reactive.lvl = t.lvl
        }
      }
    }
  }

  // Find appropriate position using the current settings
  else {
    // Check if this is event is part of session restore
    if (
      !notSessionRestore &&
      !attached &&
      // Tab is unloaded and has set url
      ((tab.discarded && tab.url !== 'about:blank') ||
        // or tab is active and sidebery got activation event before creation event (this)
        (tab.active && Tabs.activeId === tab.id) ||
        // or tab is pinned
        tab.pinned)
    ) {
      checkIfSessionIsRestoring(tab)
      if (maybeRestoredTabsDataQuerying && tab.checkingSessionRestore) {
        const sessionRestoreIsDetected = await tab.checkingSessionRestore
        tab.checkingSessionRestore = undefined
        tab.resolveSessionRestoreDetection = undefined
        if (sessionRestoreIsDetected) return
      }
    }

    // Get panel
    panel = Tabs.getPanelForNewTab(tab)
    if (!panel) return Logs.err('Cannot handle new tab: Cannot find target panel')

    // Outdent if opener tab is folded (if configured)
    const parent = Tabs.byId[tab.openerTabId ?? D.NOID]
    if (!attached && parent?.folded && Settings.state.ignoreFoldedParent) {
      tab.openerTabId = parent.parentId
    }

    // Get target index
    index = Tabs.getIndexForNewTab(panel, tab)

    // Update opener
    if (!autoGroupTab) {
      tab.openerTabId = Tabs.getParentForNewTab(panel, tab)
    }
  }

  // If the new tab has wrong position - move it
  if (panel && tab.index !== index) {
    handleNewTabMove(tab)
  }
  // If the prev newtab move already scheduled, defer it to be sure that
  // sidebery consumed all batched newtab events.
  else if (newTabMoveInProgress) {
    handleNewTabMove()
  }

  // Update tabs indexses after inserted one.
  for (let i = index; i < Tabs.list.length; i++) {
    Tabs.list[i].index++
  }

  // Set custom props
  if (Settings.state.tabsUnreadMark && tab.unread === undefined && !tab.active) {
    tab.reactive.unread = tab.unread = true
  }
  if (panel) tab.panelId = panel.id
  tab.internal = tab.url.startsWith(D.ADDON_HOST)
  if (tab.internal) tab.isGroup = Utils.isGroupUrl(tab.url)
  tab.index = index
  tab.parentId = Settings.state.tabsTree ? (tab.openerTabId ?? D.NOID) : D.NOID
  if (!tab.favIconUrl && !tab.internal && !tab.url.startsWith('a')) {
    tab.favIconUrl = Favicons.getFavicon(tab.url)
    Tabs.renderFavicon(tab)
  }
  if (!attached && !Settings.state.autoExpandTabsOnNew) {
    const parent = Tabs.byId[tab.parentId]
    if (parent && (parent.folded || Tabs.findAncestor(parent, t => t.folded))) {
      tab.invisible = true
    }
  }
  if (reopenedTabInfo?.customTitle) tab.customTitle = reopenedTabInfo.customTitle
  if (reopenedTabInfo?.customColor) {
    tab.reactive.customColor = tab.customColor = reopenedTabInfo.customColor
  }
  if (reopenedTabInfo?.seps || reopenedTabInfo?.sepEnd) {
    const was = reopenedTabInfo
    // fork: once the tab is in the list
    queueMicrotask(() => Tabs.reclaimSep(tab, was.id, was))
  }
  if (endsOf !== undefined) {
    const origId = endsOf
    queueMicrotask(() => Tabs.endAfter(tab, origId))
  }

  // Check if tab should be reopened in different container
  if (
    !attached &&
    !reopenedTabInfo &&
    tab.cookieStoreId === D.DEFAULT_CONTAINER_ID &&
    panel &&
    panel.newTabCtx !== 'none'
  ) {
    const container = Containers.reactive.byId[panel.newTabCtx]
    if (container) tab.reopenOnFirstRequestInContainer = container.id
  }

  // Put new tab in state
  Tabs.byId[tab.id] = tab
  Tabs.list.splice(index, 0, tab)
  Tabs.reactivateTab(tab)
  Sidebar.recalcTabsPanels()
  if (!tab.invisible) Sidebar.addToVisibleTabs(panel.id, tab)
  else if (Search.active && Sidebar.activePanelId === tab.panelId && !Sidebar.subPanelActive) {
    Search.searchDebounced(300)
  }
  Links.addTab(tab)

  // fork: a pinned tab that comes back takes back the children it left in the panel, where
  // they are: those still at the panel's top level
  const kids = tab.pinned ? reopenedTabInfo?.children : undefined
  if (kids && Settings.state.tabsTree && !Settings.state.pinnedAutoGroup) {
    const back = kids
      .map(id => Tabs.byId[id])
      .filter((t): t is Tab => !!t && !t.pinned && t.parentId === D.NOID)
      .filter(t => t.panelId === tab.panelId)
    const change = () => {
      for (const t of back) {
        t.parentId = tab.id
        Tabs.saveTabData(t.id, false, 250)
      }
      Tabs.updateTabsTree()
      Sidebar.recalcVisibleTabs(tab.panelId)
    }
    if (back.length) Tabs.reparent(back, change, true)
  }

  // Update tree
  if (Settings.state.tabsTree && !tab.pinned && panel) {
    let treeHasChanged = false

    // Get parent id from the next tab and update tree props
    if (tab.openerTabId === undefined) {
      const nextTab = Tabs.list[tab.index + 1]
      if (nextTab && tab.panelId === nextTab.panelId && nextTab.lvl > 0) {
        tab.parentId = nextTab.parentId
        tab.lvl = nextTab.lvl
        tab.reactive.lvl = nextTab.lvl
      }
    }

    // Find the parent tab, check if the new tab is correctly positioned
    // and update tree props
    else {
      const parent = Tabs.byId[tab.openerTabId]
      if (parent && Tabs.isSamePinnedScope(parent, tab)) {
        // If parent tab is folded
        if (parent.folded && !attached) {
          // Expand branch
          if (Settings.state.autoExpandTabsOnNew) {
            Tabs.expTabsBranch(parent.id)
          }
          // or trigger the flash animation
          else {
            Tabs.triggerFlashAnimation(parent)
          }
        }

        let insideBranch = parent.pinned
        if (!insideBranch) {
          for (let t, i = parent.index + 1; i < Tabs.list.length; i++) {
            t = Tabs.list[i]
            insideBranch = t.id === tab.id
            if (insideBranch) break
            if (t.lvl <= parent.lvl) break
          }
        }
        if (insideBranch) {
          tab.parentId = tab.openerTabId
          treeHasChanged = true
        } else {
          tab.parentId = -1
          tab.openerTabId = undefined
        }
      }
    }

    // Try to restore tree if tab was reopened and it had children
    if (reopenedTabInfo && reopenedTabInfo.children) {
      for (let t, i = tab.index + 1; i < Tabs.list.length; i++) {
        t = Tabs.list[i]
        if (t.lvl < tab.lvl || t.panelId !== panel.id) break
        if (reopenedTabInfo.children.includes(t.id)) {
          t.parentId = tab.id
          treeHasChanged = true
          Tabs.saveTabData(t.id, false, 250)
        } else if (t.lvl > tab.lvl) {
          continue
        } else {
          break
        }
      }
    }

    if (treeHasChanged) Tabs.updateTabsTree(panel.startTabIndex, panel.nextTabIndex)

    if (!attached) {
      const groupTab = Tabs.getGroupTab(tab)
      if (groupTab && !groupTab.discarded) {
        const createdTab = Tabs.getGroupedTabInfo(tab, groupTab)
        IPPC.callGroupPage(groupTab, 'update', { createdTab })
      }
    }

    if (Settings.state.colorizeTabs) Tabs.colorizeTabDebounced(tab.id, 120)
    if (Settings.state.colorizeTabsBranches && tab.lvl > 0) Tabs.setBranchColor(tab.id)

    // Inherit custom color from parent
    if (tab.openerTabId !== undefined && !tab.customColor && Settings.state.inheritCustomColor) {
      const parent = Tabs.byId[tab.openerTabId]
      if (parent?.customColor) {
        tab.reactive.customColor = tab.customColor = parent.customColor
      }
    }
  }

  Tabs.saveTabData(tab.id, false, 250)
  Tabs.cacheTabsData()

  // Update openerTabId
  if (initialOpenerId !== tab.openerTabId) {
    let newOpenerTabId
    if (tab.openerTabId === undefined || tab.openerTabId === -1) newOpenerTabId = tab.id
    else newOpenerTabId = tab.openerTabId

    browser.tabs.update(tab.id, { openerTabId: newOpenerTabId }).catch(err => {
      Logs.err('Tabs.onTabCreated: Cannot update openerTabId', err)
    })
  }

  // Update succession
  Tabs.updateSuccessionDebounced(100)

  if (createGroup && !tab.pinned && initialOpener) {
    waitForNewTabMove().then(() => {
      Tabs.groupTabs([tab.id], { title: initialOpener.title, pinnedTab: initialOpener })
    })
  }

  // Hide native tab if needed
  if (!tab.active && !tab.pinned) {
    const activeTab = Tabs.byId[Tabs.activeId]
    const hideInactive = Settings.state.hideInact && activeTab && activeTab.panelId !== panel.id
    const hideFolded = Settings.state.hideFoldedTabs && tab.invisible
    if (hideInactive || hideFolded) {
      browser.tabs.hide?.(tab.id).catch(err => {
        Logs.err('Tabs.onTabCreated: Cannot hide tab:', err)
      })
    }
  }

  // Scroll to new inactive tab
  if (
    !tab.pinned &&
    !tab.active &&
    !tab.invisible &&
    tab.panelId === Sidebar.activePanelId &&
    Settings.state.autoScrollToNewTab
  ) {
    Tabs.scrollToTabDebounced(120, tab.id, true)
  }

  // Re-run activation event (if the tab was attached externally)
  if (tab.active && deferredActivationHandling.id === tab.id && deferredActivationHandling.cb) {
    deferredActivationHandling.cb()
    deferredActivationHandling.cb = null
  }

  if (attached && (tab.audible || tab.mediaPaused || tab.mutedInfo?.muted)) {
    Sidebar.updateMediaStateOfPanelDebounced(100, tab.panelId, tab)
  }

  if (Sidebar.reactive.hiddenPanelsPopup) {
    Sidebar.closeHiddenPanelsPopup(true)
  }

  if (Tabs.badgeRulesEnabled && tab.discarded) {
    Tabs.updateBadge(tab)
  }
}

const NEW_TAB_MOVE_DELAY = 200

let handleNewTabMoveTimeout: number | undefined
let newTabToMove: Tab | undefined
let waitingNewTabMove: (() => void)[] = []
let newTabMoveInProgress = false

function handleNewTabMove(newTab?: Tab) {
  // Change the target tab only if the newTab is set.
  // Without it, just restart timeout.
  if (newTab) {
    // There is already a new tab waiting for move
    if (newTabToMove) {
      // Reset the previous new tab to sort all tabs
      newTabToMove = undefined
    }
    // There is no new tab and no movement is in progress
    else if (!newTabMoveInProgress) {
      // Set tab to move as this is the first new tab in a while (NEW_TAB_MOVE_DELAY)
      newTabToMove = newTab
    }
  }

  newTabMoveInProgress = true

  clearTimeout(handleNewTabMoveTimeout)
  handleNewTabMoveTimeout = setTimeout(() => {
    handleNewTabMoveTimeout = undefined

    // There is still tabs data querying, canceling moving...
    if (maybeRestoredTabsDataQuerying) {
      newTabMoveInProgress = false
      if (waitingNewTabMove.length) {
        waitingNewTabMove.forEach(cb => cb())
        waitingNewTabMove = []
      }
      return
    }

    const tab = newTabToMove
    if (!tab) {
      Tabs.sortNativeTabs().finally(() => (newTabMoveInProgress = false))
    } else {
      Tabs.moveNativeToOwnPlace(tab).finally(() => {
        newTabMoveInProgress = false
        newTabToMove = undefined

        if (waitingNewTabMove.length) {
          waitingNewTabMove.forEach(cb => cb())
          waitingNewTabMove = []
        }
      })
    }
  }, NEW_TAB_MOVE_DELAY)
}

function cancelDeferredMovingOfNewTabs() {
  clearTimeout(handleNewTabMoveTimeout)
  handleNewTabMoveTimeout = undefined
  newTabToMove = undefined
  newTabMoveInProgress = false

  if (waitingNewTabMove.length) {
    waitingNewTabMove.forEach(cb => cb())
    waitingNewTabMove = []
  }
}

async function waitForNewTabMove() {
  if (handleNewTabMoveTimeout === undefined) return

  return new Promise<void>(ok => {
    waitingNewTabMove.push(ok)
  })
}

/**
 * Tabs.onUpdated
 */
function onTabUpdated(tabId: ID, change: browser.tabs.ChangeInfo, nativeTab: NativeTab): void {
  if (nativeTab.windowId !== Windows.id) return
  if (change.pinned !== undefined) Tabs.checkSync()
  if (!Tabs.ready || waitForOtherReopenedTabsBuffer || Tabs.sorting) {
    Tabs.deferredEventHandling.push(() => onTabUpdated(tabId, change, nativeTab))
    return
  }
  if (Tabs.detachingTabIds.has(tabId)) return
  if (maybeRestoredTabsDataQuerying) {
    if (change.pinned !== undefined) missedInRestoreCheck = true
    return
  }

  const tab = Tabs.byId[tabId]
  if (!tab) {
    return Logs.warn(`Tabs.onTabUpdated: Cannot find local tab: ${tabId}`, Object.keys(change))
  }

  // Logs.info('Tabs.onTabUpdated:', tabId, Object.keys(change))
  let ts

  // Discarded
  if (change.discarded !== undefined) {
    if (change.discarded) {
      // Update successor tab for active tab
      Tabs.updateSuccessionDebounced(15)

      if (tab.status === 'loading') {
        tab.status = 'complete'
        tab.reactive.status = TabStatus.Complete
      }
      if (tab.loading) tab.loading = false
      let mediaStateChanged = false
      if (tab.audible) {
        mediaStateChanged = true
        tab.audible = false
        tab.reactive.mediaAudible = false
      }
      if (tab.mediaPaused) {
        mediaStateChanged = true
        tab.mediaPaused = false
        tab.reactive.mediaPaused = false
      }
      if (mediaStateChanged) {
        Sidebar.updateMediaStateOfPanelDebounced(100, tab.panelId, tab)
      }
      if (tab.badgeUrgent) {
        Tabs.resetUrgencyAndValuelessBadge(tab)
        Tabs.propagateBadgeUrgency(tab)
      }

      if (!tab.favIconUrl && change.favIconUrl === undefined) {
        change.favIconUrl = Favicons.getFavicon(tab.url)
      }
    }

    Sidebar.checkDiscardedTabsInPanelDebounced(tab.panelId, 120)

    if (Settings.state.hideUnloadedTabs) {
      if (change.discarded) browser.tabs.hide?.([tabId])
      else browser.tabs.show?.([tabId])
    }

    // Update group
    const groupTab = Tabs.getGroupTab(tab)
    if (groupTab && !groupTab.discarded) Tabs.updateGroupOrItsChild(groupTab, nativeTab.id)
  }

  // Status change
  if (change.status !== undefined) {
    const complete = change.status === 'complete'
    if (complete && !tab.active) {
      if (ts === undefined) ts = Date.now()
      tab.lastActivity = ts
    } else {
      tab.lastActivity = undefined
    }
    if (complete && nativeTab.url[0] !== 'a') {
      if (Settings.state.animations && change.status !== tab.status) {
        Tabs.triggerFlashAnimation(tab)
      }
      if (tab.internal) Tabs.renderFavicon(tab)
    }
    if (change.url && tab.mediaPaused) {
      Tabs.checkPausedMedia(tabId).then(stillPaused => {
        if (stillPaused === null || stillPaused) return
        tab.mediaPaused = false
        tab.reactive.mediaPaused = false
        Sidebar.updateMediaStateOfPanelDebounced(100, tab.panelId, tab)
      })
    }
  }

  // Url
  let branchColorizationNeeded = false
  if (change.url !== undefined) {
    if (change.url !== tab.url) {
      const isInternal = change.url.startsWith(D.ADDON_HOST)
      const isGroup = isInternal && Utils.isGroupUrl(change.url)
      if (tab.isGroup !== isGroup) {
        tab.reactive.isGroup = tab.isGroup = isGroup
      }
      tab.internal = isInternal
      Tabs.cacheTabsData()

      // Hash messaging
      if (isGroup && tab.cookieStoreId !== D.DEFAULT_CONTAINER_ID && change.url.endsWith('!s!~')) {
        IPPC.onHashMsg(tab, change.url)
      }

      // Reset favicon (to cached)
      if (tab.internal || !Utils.sameStart(change.url, tab.url, 16)) {
        change.favIconUrl = Favicons.getFavicon(change.url)
      }

      // Update URL of the linked group page (for pinned tab)
      if (tab.pinned && tab.relGroupId !== undefined) {
        const groupTab = Tabs.byId[tab.relGroupId]
        if (groupTab) {
          const groupUrl = Utils.createGroupUrl(tab.title, change.url, tab.cookieStoreId)
          browser.tabs.update(groupTab.id, { url: groupUrl }).catch(err => {
            Logs.err('Tabs.onTabUpdated: Cannot reload related group page:', err)
          })
        }
      }

      // Reset pause state
      if (tab.mediaPaused) {
        Tabs.checkPausedMedia(tabId).then(stillPaused => {
          if (stillPaused === null || stillPaused) return
          tab.mediaPaused = false
          tab.reactive.mediaPaused = false
          Sidebar.updateMediaStateOfPanelDebounced(100, tab.panelId, tab)
        })
      }

      // Re-color tab
      if (Settings.state.colorizeTabs) {
        Tabs.colorizeTabDebounced(tabId, 120)
      }

      // Check if branch re-colorization is needed
      if (Settings.state.colorizeTabsBranches) {
        branchColorizationNeeded = tab.isParent && tab.lvl === 0
        if (tab.lvl === 0) tab.reactive.branchColor = null
      }

      // Check if tab should be moved to another panel
      if (Tabs.moveRules.length && !tab.pinned && change.url !== 'about:blank') {
        Tabs.moveByRule(tabId, 120)
      }

      // Update url counter
      Links.updTab(tab, change.url)

      // Update filtered results
      if (Search.active && Sidebar.activePanelId === tab.panelId && !Sidebar.subPanelActive) {
        Search.searchDebounced(500)
      }

      // Update group
      const groupTab = Tabs.getGroupTab(tab)
      if (groupTab && !groupTab.discarded) Tabs.updateGroupOrItsChild(groupTab, nativeTab.id)
    }

    // Set url update timestamp
    if (!tab.internal) {
      if (ts === undefined) ts = Date.now()
      tab.lastActivity = ts
    }
  }

  // Handle favicon
  if (change.favIconUrl !== undefined) {
    // Ignore `null` favicon
    if (change.favIconUrl === null) change.favIconUrl = undefined
    // Handle Firefox internal favicon
    else if (change.favIconUrl.startsWith('chrome:')) {
      if (change.favIconUrl === 'chrome://global/skin/icons/warning.svg') {
        tab.warn = true
        tab.reactive.warn = true
      }
      change.favIconUrl = ''
    }
  }

  // Handle title change
  if (change.title !== undefined) {
    if (change.title.startsWith(EXT_HOST)) change.title = tab.title

    // Reset custom title
    if (tab.isGroup && tab.active && change.title !== D.GROUP_INITIAL_TITLE) {
      if (tab.customTitle) {
        tab.customTitle = undefined
        Tabs.renderTitle(tab)
      }
    }

    // Update filtered results
    if (Search.active && Sidebar.activePanelId === tab.panelId && !Sidebar.subPanelActive) {
      Search.searchDebounced(500)
    }

    // Update group
    const groupTab = Tabs.getGroupTab(tab)
    if (groupTab && !groupTab.discarded) Tabs.updateGroupOrItsChild(groupTab, nativeTab.id)
  }

  // Reset mediaPaused flag
  if (change.audible !== undefined && change.audible && tab.mediaPaused) {
    tab.mediaPaused = false
    tab.reactive.mediaPaused = false
  }

  const pinned = change.pinned !== undefined && !tab.pinned && change.pinned
  const unpinned = change.pinned !== undefined && tab.pinned && !change.pinned
  // fork: a pin, or an unpin made elsewhere (browser menu, another extension), leaves the tab's
  // separators and end marks to its groups
  if (pinned || (unpinned && !tab.unpinning)) {
    // the browser moved it to the pinned tabs a moment ago, which took it out of its groups:
    // what it still holds are groups that went whole, and they end here
    const moved = tab.moveTime !== undefined && tab.moveTime + 1000 > Date.now()
    if (pinned && moved) Tabs.setMarks(tab, undefined, 0)
    else Tabs.handOverSep(tab, { leavesScope: true })
  }

  // Update tab object
  Object.assign(tab, change)

  // Handle media state change
  if (change.audible !== undefined || change.mutedInfo?.muted !== undefined) {
    Sidebar.updateMediaStateOfPanelDebounced(100, tab.panelId, tab)
  }

  // Handle unpinned tab
  if (unpinned) {
    Tabs.cacheTabsData(640)

    let panel
    if (Settings.state.pinnedTabsPosition === 'panel') {
      panel = Sidebar.panelsById[tab.panelId]
    } else {
      panel = Sidebar.panelsById[Sidebar.activePanelId]
      if (!Utils.isTabsPanel(panel)) panel = Sidebar.panelsById[Sidebar.prevTabsPanelId]
    }
    if (!Utils.isTabsPanel(panel)) panel = Sidebar.panels.find(Utils.isTabsPanel)

    if (Utils.isTabsPanel(panel)) {
      // Tab unpinning wasn't handled, do it here
      if (!tab.unpinning) {
        const relGroupTab = Tabs.byId[tab.relGroupId]
        const oldIndex = tab.index
        let dstIndex = panel.startTabIndex - 1
        // Place unpinned parent right before its first child so its branch stays intact
        if (!relGroupTab && Settings.state.tabsTree && tab.isParent) {
          const firstChild = Tabs.list.find(
            t => !t.pinned && t.panelId === panel.id && t.parentId === tab.id
          )
          if (firstChild) dstIndex = firstChild.index - 1
        }
        tab.dstPanelId = tab.panelId = panel.id
        Tabs.list.splice(oldIndex, 1)
        Tabs.list.splice(dstIndex, 0, tab)
        Tabs.updateTabsIndexes()
        Sidebar.recalcTabsPanels()
        if (Settings.state.tabsTree && tab.isParent) {
          let contiguous = true
          for (let i = tab.index + 1; i < Tabs.list.length; i++) {
            const t = Tabs.list[i]
            if (t.panelId !== tab.panelId) break
            if (t.parentId === tab.id) {
              if (!contiguous) {
                t.parentId = D.NOID
                t.invisible = false
                Tabs.saveTabData(t.id)
              }
            } else if (contiguous && !Tabs.findAncestor(t, a => a.id === tab.id)) {
              contiguous = false
            }
          }
          Tabs.updateTabsTree()
        }
        if (Settings.state.pinnedTabsPosition !== 'panel') Sidebar.recalcVisibleTabs()
        else Sidebar.recalcVisibleTabs(tab.panelId)
        if (Settings.state.hideFoldedTabs) Tabs.updateNativeTabsVisibility()

        if (relGroupTab) {
          Tabs.replaceRelGroupWithPinnedTab(relGroupTab, tab)
        } else if (dstIndex !== oldIndex) {
          Tabs.moveNativeToOwnPlace(tab)
        } else {
          Tabs.saveTabData(tab.id)
        }
      }
      if (nativeTab.active) Sidebar.activatePanel(panel.id)
    }
    if (tab.audible || tab.mediaPaused || tab.mutedInfo?.muted) {
      Sidebar.updateMediaStateOfPanelDebounced(100, tab.panelId, tab)
    }

    // Update filtered results
    if (Search.active) Search.searchDebounced(300)
  }

  // fork: the containers Unpin took whole come back once their last tab is in the panel
  if (unpinned) Tabs.pinChanged(tab)

  // Handle pinned tab
  if (pinned) {
    Tabs.cacheTabsData(640)

    const prevPanelId = tab.prevPanelId
    const panelId = tab.panelId

    const prevPanel = Sidebar.panelsById[prevPanelId]
    const panel = Sidebar.panelsById[panelId]

    // The tab was moved to another panel during the pinning
    // process so I need to restore the previous one.
    if (prevPanel && tab.moveTime && tab.moveTime + 1000 > Date.now()) {
      tab.panelId = prevPanelId
      Tabs.saveTabData(tab.id)

      // Switch back to the actual panel
      if (
        tab.active &&
        panelId === Sidebar.activePanelId &&
        prevPanelId !== Sidebar.activePanelId
      ) {
        Sidebar.activatePanel(tab.panelId)
      }
    }

    // Restore children detached during Firefox's pre-pin move event
    const movedBranch = consumeMovedParentBranch(tab.id)
    let restoredChildren = false
    if (Settings.state.tabsTree && movedBranch) {
      for (const childId of movedBranch.childIds) {
        const child = Tabs.byId[childId]
        if (!child || child.pinned || !Tabs.isSamePinnedScope(tab, child)) continue
        child.parentId = tab.id
        restoredChildren = true
        Tabs.saveTabData(child.id)
      }
      if (restoredChildren && movedBranch.folded) {
        tab.reactive.folded = tab.folded = true
        Tabs.saveTabData(tab.id)
      }
    }

    Sidebar.recalcTabsPanels()
    Tabs.updateTabsTree()
    // fork: a tab pinned by Sidebery into a folded group opens it
    Tabs.pinnedBySidebery(tab)
    Tabs.pinChanged(tab)
    // A pinned tab has no parent: updateTabsTree dropped the one in its saved data
    Tabs.saveTabData(tab.id)
    if (panel) Sidebar.recalcVisibleTabs(panelId)
    if (prevPanel && panelId !== prevPanelId) Sidebar.recalcVisibleTabs(prevPanelId)
    if (restoredChildren && tab.folded && Settings.state.hideFoldedTabs) {
      const toHide: ID[] = []
      Tabs.forEachDescendant(tab, t => {
        if (t.invisible) toHide.push(t.id)
      })
      if (toHide.length) {
        browser.tabs.hide?.(toHide).catch(err => {
          Logs.err('Tabs.onTabUpdated: Cannot hide folded pinned branch:', err)
        })
      }
    }

    const actualPanel = Sidebar.panelsById[tab.panelId]

    if (Utils.isTabsPanel(actualPanel) && !actualPanel.reactive.len) {
      if (actualPanel.noEmpty && !Sidebar.convertingPanelLock) {
        Tabs.createTabInPanel(actualPanel)
      }
    }

    // Update filtered results
    if (Search.active) Search.searchDebounced(300)
  }

  // Colorize branch
  if (branchColorizationNeeded) Tabs.colorizeBranch(tab.id)

  accumulateChangesForBatchUpdate(tab, change)
}

let changeLock = false
const changesBuf = new Map<Tab, browser.tabs.ChangeInfo>()
function accumulateChangesForBatchUpdate(tab: Tab, change: browser.tabs.ChangeInfo) {
  if (changeLock) {
    let bufferedChange = changesBuf.get(tab)
    if (bufferedChange) Object.assign(bufferedChange, change)
    else bufferedChange = change
    changesBuf.set(tab, bufferedChange)
    return
  }

  updTabReactiveProps(change, tab)

  changeLock = true
  setTimeout(() => {
    changeLock = false
    updTabsReactiveProps()
  }, Settings.state.tabUpdDelay)
}

function updTabsReactiveProps() {
  if (!changesBuf.size) return
  changesBuf.forEach(updTabReactiveProps)
  changesBuf.clear()
}

function updTabReactiveProps(change: browser.tabs.ChangeInfo, tab: Tab) {
  const tChange = change.title !== undefined
  const uChange = change.url !== undefined
  const dChange = change.discarded !== undefined
  const pChange = change.pinned !== undefined
  if (change.audible !== undefined) tab.reactive.mediaAudible = change.audible
  if (dChange) tab.reactive.discarded = change.discarded as boolean
  if (change.favIconUrl !== undefined) {
    if (tab.internal) tab.favIconUrl = undefined
    Tabs.renderFavicon(tab)
  }
  if (change.mutedInfo?.muted !== undefined) tab.reactive.mediaMuted = change.mutedInfo.muted
  if (pChange) tab.reactive.pinned = change.pinned as boolean
  if (change.status !== undefined) tab.reactive.status = Tabs.getStatus(tab)
  if (tChange) Tabs.renderTitle(tab)
  if (uChange) tab.reactive.url = change.url as string
  if (!tab.internal && (tChange || uChange || dChange || pChange)) {
    Tabs.updateBadge(tab, change)
  }
}

let recentlyRemovedChildParentMap: Record<ID, ID> | null = null
let rememberChildTabsTimeout: number | undefined
function rememberChildTabs(childId: ID, parentId: ID): void {
  if (!recentlyRemovedChildParentMap) recentlyRemovedChildParentMap = {}
  recentlyRemovedChildParentMap[childId] = parentId

  clearTimeout(rememberChildTabsTimeout)
  rememberChildTabsTimeout = setTimeout(() => {
    recentlyRemovedChildParentMap = null
  }, 100)
}

/**
 * Tabs.onRemoved
 */
function onTabRemoved(tabId: ID, info: browser.tabs.RemoveInfo, detached?: boolean): void {
  if (info.windowId !== Windows.id) return
  Tabs.checkSync()
  if (!Tabs.ready || waitForOtherReopenedTabsBuffer || Tabs.sorting) {
    Tabs.deferredEventHandling.push(() => onTabRemoved(tabId, info, detached))
    return
  }
  if (info.isWindowClosing) return
  if (Tabs.ignoreTabsEvents) return
  if (maybeRestoredTabsDataQuerying) {
    if (Tabs.byId[tabId]) missedInRestoreCheck = true
    return
  }
  if (Tabs.tabsReinitializing) return Tabs.reinitTabs()
  // Reset the new tab for deferred moving to sort all tabs
  if (handleNewTabMoveTimeout !== undefined) newTabToMove = undefined

  // Logs.info('Tabs.onTabRemoved', tabId)

  const removedExternally = !Tabs.removingTabs || !Tabs.removingTabs.length
  if (Tabs.removingTabs.length > 0) {
    Tabs.checkRemovedTabs()

    const rmIndex = Tabs.removingTabs.indexOf(tabId)
    if (rmIndex !== -1) Tabs.removingTabs.splice(rmIndex, 1)
  }

  // Try to get removed tab and its panel
  movedParentBranches.delete(tabId)
  const tab = Tabs.byId[tabId]

  // fork: a tab closed elsewhere leaves the selection of other tabs as it is
  if (removedExternally) {
    if (tab?.sel) {
      Menu.close()
      Selection.deselectTab(tabId)
    }
  } else if (!Tabs.removingTabs.length) {
    Menu.close()
    Selection.resetSelection()
  }
  if (!tab) {
    Logs.warn(`Tabs.onTabRemoved: Cannot find tab: ${tabId}`)
    return Tabs.reinitTabs()
  }

  const toShow: ID[] = []
  const nextTab = Tabs.list[tab.index + 1]
  const pinnedDescendants =
    Settings.state.tabsTree && tab.isParent && tab.pinned ? Tabs.getBranch(tab, false) : undefined
  const hasChildren =
    Settings.state.tabsTree &&
    tab.isParent &&
    (tab.pinned
      ? !!pinnedDescendants?.length
      : !!(nextTab && nextTab.parentId === tab.id && nextTab.panelId === tab.panelId))
  let removedTabInfo: RemovedTabInfo | undefined

  // Update temp list of removed tabs for restoring reopened tabs state
  if (
    !detached &&
    tab.url !== NEWTAB_URL && // Ignore new tabs
    tab.url !== 'about:blank' && // Ignore new tabs
    (tab.isParent || !tab.url.startsWith('m')) // and non-parent addon pages
  ) {
    removedTabInfo = {
      id: tab.id,
      index: tab.index,
      title: tab.title,
      parentId: recentlyRemovedChildParentMap?.[tab.id] ?? tab.parentId,
      panelId: tab.panelId,
      customTitle: tab.customTitle,
      customColor: tab.customColor,
    }
    Tabs.closedMarks(tab, removedTabInfo)
    Tabs.removedTabs.unshift(removedTabInfo)
    if (Tabs.removedTabs.length > 64) {
      Tabs.setRemovedTabs(Tabs.removedTabs.slice(0, 50))
    }
  }

  // Remember removed tab
  if (removedExternally && !detached) {
    Tabs.rememberRemoved([tab])
  }

  // Cancel confirmation for previous close event
  if (Popups.reactive.confirm) {
    Popups.finishConfirmation(false)
  }

  const autoGroup =
    !tab.pinned &&
    !tab.isGroup &&
    !tab.folded &&
    hasChildren &&
    Settings.state.autoGroupOnClose &&
    !Settings.state.autoGroupOnCloseMouseOnly &&
    (tab.lvl === 0 || !Settings.state.autoGroupOnClose0Lvl)

  // fork: its separators and end marks stay with the rest of its groups. Children that close
  // with it hand theirs on first; children that take its place take its marks.
  let heirs: Tab[] | undefined
  if (hasChildren && !detached) {
    const branch = pinnedDescendants ?? Tabs.getBranch(tab, false)
    Tabs.handOverClosing(branch.filter(t => t.removing))
    // children that close only after a question keep their marks until the answer
    const rmKids =
      !tab.reopening &&
      !Search.active &&
      (Settings.rmChildTabsAll || (Settings.rmChildTabsFolded && tab.folded))
    if (!tab.pinned && !tab.reopening && !rmKids) {
      const kids = branch.filter(t => t.parentId === tab.id && !t.removing)
      const onlyFirst = !autoGroup && Settings.state.treeRmOutdent === 'first_child'
      heirs = onlyFirst ? kids.slice(0, 1) : kids
    }
  }
  Tabs.handOverSep(tab, { leavesScope: true, closing: true, heirs })

  // Handle child tabs
  let fullVisTabsRecalcNeeded = false
  handling_descendants: if (hasChildren) {
    const toRemove = []
    const outdentOnlyFirstChild =
      !tab.pinned && !autoGroup && Settings.state.treeRmOutdent === 'first_child'
    const firstChild = pinnedDescendants ? pinnedDescendants[0] : nextTab
    const rmFoldedChildTabs = Settings.rmChildTabsFolded && !Search.active
    const rmAllChildTabs = Settings.rmChildTabsAll && !Search.active

    // Handle reopening tab in different container
    if (tab.reopening && tab.reopening.newId !== D.NOID) {
      const newTab = Tabs.byId[tab.reopening.newId]
      // New tab is already created
      if (newTab) {
        newTab.folded = tab.folded
        newTab.reactive.folded = tab.folded
        newTab.isParent = tab.isParent
        newTab.reactive.isParent = tab.isParent
        Tabs.forEachDescendant(tab, t => {
          if (!t.reopening && t.parentId === tab.id) {
            t.parentId = newTab.id
            Tabs.saveTabData(t.id)
          }
        })
        break handling_descendants
      }
    }

    const descendants = pinnedDescendants ?? Tabs.getBranch(tab, false)
    for (const t of descendants) {
      // Tab will be detached, so skip handling it
      if (detached && Tabs.detachingTabIds.has(t.id)) continue

      if (t.parentId === tab.id && !detached) {
        rememberChildTabs(t.id, tab.id)
        if (removedTabInfo?.children) removedTabInfo.children.push(t.id)
        else if (removedTabInfo) removedTabInfo.children = [t.id]
      }

      const willBeRemoved = t.removing
      if (!willBeRemoved) {
        const shouldBeRemoved =
          (rmFoldedChildTabs && tab.folded && !detached && !tab.reopening) ||
          (rmAllChildTabs && !detached && !tab.reopening)
        // Remove folded tabs
        if (shouldBeRemoved) {
          toRemove.push(t.id)
          continue
        }
        // Or just make them visible, but only if this child tab is a direct
        // descendant OR its branch is not folded
        else if (
          t.invisible &&
          (t.parentId === tabId || !Tabs.findAncestor(t, p => p.id !== tabId && p.folded))
        ) {
          t.invisible = false
          fullVisTabsRecalcNeeded = true
          if (t.hidden) toShow.push(t.id)
        }
      }

      // Auto grouping
      if (autoGroup && t.parentId === tabId) {
        Tabs.groupOnClosing(tab.id, tab.title, tab.active, t.id)
      }

      // Decrease indent level of tabs in branch
      // First child
      if (firstChild && firstChild.id === t.id) {
        t.parentId = tab.parentId
        t.reactive.lvl = t.lvl = tab.lvl
      }
      // Other tabs in branch
      else {
        // Direct descendant
        if (t.parentId === tab.id) {
          // Set the first child tab as new parent tab (preserve indent)
          if (outdentOnlyFirstChild && firstChild) {
            t.parentId = firstChild.id
            if (!firstChild.isParent) {
              firstChild.isParent = true
              firstChild.reactive.isParent = true
            }
          }
          // Outdent
          else {
            t.parentId = tab.parentId
            t.reactive.lvl = t.lvl = tab.lvl
          }
        }
        // Other descendants
        else {
          const parentTab = Tabs.byId[t.parentId]
          if (parentTab) {
            t.reactive.lvl = t.lvl = parentTab.lvl + 1
          }
        }
      }

      // Save updated child tabs
      if (!willBeRemoved) Tabs.saveTabData(t.id, false, 250)
    }

    // Remove child tabs
    if (Settings.state.rmChildTabs !== 'none' && toRemove.length) {
      Tabs.removeTabs(toRemove, false, tab)
    }

    // Show hidden native tabs
    if (toShow.length) {
      browser.tabs.show?.(toShow).catch(() => {
        Logs.warn('Tabs.onTabRemoved: Cannot show native tabs')
      })
    }
  }

  // Shift tabs after removed one
  for (let i = tab.index + 1; i < Tabs.list.length; i++) {
    Tabs.list[i].index--
  }
  delete Tabs.byId[tabId]
  Tabs.list.splice(tab.index, 1)
  Sidebar.recalcTabsPanels()

  // Update url counter
  Links.rmTab(tab)

  // Remove tab from locked height map
  if (Tabs.tabsWithLockedHeight.size) {
    Tabs.tabsWithLockedHeight.delete(tab)
  }

  // Get panel of removed tab
  const panel = Sidebar.panelsById[tab.panelId]
  if (!Utils.isTabsPanel(panel)) {
    Logs.err('Tabs.onTabRemoved: Wrong panel')
    return
  }

  if (fullVisTabsRecalcNeeded && !Tabs.removingTabs.length) {
    if (tab.pinned && Settings.state.pinnedTabsPosition !== 'panel') Sidebar.recalcVisibleTabs()
    else Sidebar.recalcVisibleTabs(panel.id)
  } else Sidebar.removeFromVisibleTabs(panel.id, tabId)

  // No-empty
  if (!tab.pinned && panel.noEmpty && !panel.reactive.len && !Sidebar.convertingPanelLock) {
    Tabs.createTabInPanel(panel, { active: false })
  }

  // Recalc urgency for ancestors
  if (tab.badgeUrgent) {
    Tabs.propagateBadgeUrgency(tab, false)
  }

  // Update media badges
  if (tab.audible || tab.mediaPaused || tab.mutedInfo?.muted) {
    Sidebar.updateMediaStateOfPanelDebounced(120, tab.panelId)
  }

  if (tab.parentId !== D.NOID) removedParentIds.add(tab.parentId)

  // On removing the last tab
  if (!Tabs.removingTabs.length) {
    // Update parent tab state: of every tab the batch removed, as it may span several branches
    for (const parentId of Settings.state.tabsTree ? removedParentIds : []) {
      const parentTab = Tabs.byId[parentId]
      if (parentTab) {
        // Parent tab is not parent anymore
        const stillParent = parentTab.pinned
          ? Tabs.list.some(t => t.parentId === parentTab.id)
          : Tabs.list[parentTab.index + 1]?.parentId === parentId
        if (!stillParent) {
          parentTab.isParent = false
          parentTab.folded = false
          parentTab.reactive.isParent = false
          parentTab.reactive.folded = false
          parentTab.reactive.branchLen = 0
        } else if (parentTab.folded) {
          Tabs.recalcBranchLen(parentTab.id)
        } else if (removedExternally && parentId === tab.parentId) {
          parentTab.reactive.branchLen--
        }
      }
    }
    removedParentIds.clear()

    // Save new tabs state
    Tabs.cacheTabsData()

    // Update succession
    const tabSuccessor = Tabs.updateSuccessionDebounced(0)

    // Switch to another panel if current is hidden
    if (
      Settings.state.hideEmptyPanels &&
      !panel.tabs.length &&
      Tabs.activeId !== tabId && // <- b/c panel will be switched in onTabActivated
      !panel.pinnedTabs.length &&
      Sidebar.activePanelId === panel.id &&
      !Sidebar.switchingLock
    ) {
      const activeTab = Tabs.byId[Tabs.activeId]
      if (activeTab && !activeTab.pinned) Sidebar.activatePanel(activeTab.panelId)
      else if (tabSuccessor) Sidebar.activatePanel(tabSuccessor.panelId)
      else Sidebar.switchToNeighbourPanel()
    }

    // Update filtered results
    if (Search.active) Search.search()
  }

  // Reload related group for pinned tab
  const pinGroupTab = Tabs.byId[tab.relGroupId]
  if (tab.pinned && pinGroupTab) {
    const groupUrl = new URL(pinGroupTab.url)
    groupUrl.searchParams.delete('pin')
    browser.tabs.update(tab.relGroupId, { url: groupUrl.href }).catch(err => {
      Logs.err('Tabs.onTabRemoved: Cannot reload related group page:', err)
    })
  }

  // Update group page info
  const groupTab = Tabs.getGroupTab(tab)
  if (groupTab && !groupTab.discarded) {
    IPPC.callGroupPage(groupTab, 'update', { removedTab: tab.id })
  }

  // Cleanup IPPC
  if (tab.isGroup) {
    IPPC.reset(tab)
  }

  if (Preview.state.targetTabId === tabId) {
    Preview.resetTargetTab(tabId)
  }
}

let _ignoreMoveEvents = false

/**
 * Tabs.onMoved
 */
function onTabMoved(id: ID, info: browser.tabs.MoveInfo): void {
  if (info.windowId !== Windows.id) return
  Tabs.checkSync()
  if (_ignoreMoveEvents) return
  if (!Tabs.ready) {
    Tabs.deferredEventHandling.push(() => onTabMoved(id, info))
    return
  }
  if (Tabs.ignoreTabsEvents) return
  if (maybeRestoredTabsDataQuerying) {
    if (Tabs.byId[id]?.moving === undefined) missedInRestoreCheck = true
    return
  }
  if (Tabs.tabsReinitializing) return Tabs.reinitTabs()
  if (Tabs.detachingTabIds.has(id)) return
  // Reset the new tab for deferred moving to sort all tabs
  if (handleNewTabMoveTimeout !== undefined) newTabToMove = undefined

  const tab = Tabs.byId[id]
  if (!tab) {
    const msg = `Tab cannot be moved: #${id} ${info.fromIndex} > ${info.toIndex} (not found by id)`
    Logs.warn(msg)
    return
  }

  // Logs.info('Tabs.onTabMove', id, info.fromIndex, info.toIndex)

  // Check if tab moved by Sidebery so no additional handling is needed
  if (tab.moving !== undefined) {
    tab.dstPanelId = D.NOID
    Tabs.saveTabData(id)
    Tabs.cacheTabsData(640)
    if (tab.active) Tabs.updateSuccessionDebounced(0)
    return
  }

  if (tab.unpinning) return

  // Move tab in tabs array
  const toTab = Tabs.list[info.toIndex]
  const movedTab = Tabs.list[info.fromIndex]
  let detachedFoldedBranch = false
  let branchGoes: ID[] | undefined
  if (movedTab && movedTab.id === id) {
    movedParentBranches.delete(id)
    // Detach children before moving an unpinned parent away so updateTabsTree cannot adopt intervening tabs
    if (
      Settings.state.tabsTree &&
      !movedTab.pinned &&
      movedTab.isParent &&
      info.fromIndex !== info.toIndex
    ) {
      const childIds: ID[] = []
      branchGoes = undefined
      for (let i = info.fromIndex + 1; i < Tabs.list.length; i++) {
        const child = Tabs.list[i]
        if (child.lvl <= movedTab.lvl) break
        if (child.parentId === movedTab.id) {
          childIds.push(child.id)
          child.parentId = movedTab.parentId
        }
      }
      if (childIds.length) {
        detachedFoldedBranch = movedTab.folded
        if (info.toIndex < info.fromIndex) {
          let atPinnedBoundary = true
          const now = Date.now()
          for (let i = 0; i < info.toIndex; i++) {
            const t = Tabs.list[i]
            const recentlyMoved = t.moveTime !== undefined && t.moveTime + 1000 > now
            if (!t.pinned && !recentlyMoved) {
              atPinnedBoundary = false
              break
            }
          }
          if (atPinnedBoundary) {
            rememberMovedParentBranch(id, childIds, movedTab.folded)
            branchGoes = childIds
          }
        }
      }
    }
    // fork: a move made elsewhere takes the tab out of its groups; it joins those where it lands.
    // The children of a tab on its way to the pinned tabs go with it.
    if (info.fromIndex !== info.toIndex) {
      const leaving = branchGoes && new Set([id, ...branchGoes])
      Tabs.handOverSeps([movedTab], leaving ? { leaving } : undefined)
    }
    Tabs.list.splice(info.fromIndex, 1)
  } else {
    // fork: an earlier move was missed; checkSync lays the list out as the browser has it
    Logs.warn(`Tabs.onTabMoved: #${id} ${info.fromIndex} > ${info.toIndex}: Not found by index`)
    return
  }

  movedTab.moveTime = Date.now()
  movedTab.prevPanelId = movedTab.panelId

  Tabs.list.splice(info.toIndex, 0, movedTab)

  // Update tabs indexes.
  const minIndex = Math.min(info.fromIndex, info.toIndex)
  const maxIndex = Math.max(info.fromIndex, info.toIndex)
  Tabs.updateTabsIndexes(minIndex, maxIndex + 1)
  if (Settings.state.tabsTree) Tabs.leaveTornBranch(movedTab)

  // Remove badge urgency from old ancestors / panel
  if (tab.badgeUrgent) Tabs.propagateBadgeUrgency(tab, false)

  // Update tab's panel id
  let srcPanel
  let dstPanel
  if (!movedTab.pinned) {
    srcPanel = Sidebar.panelsById[movedTab.panelId]
    dstPanel = Sidebar.panelsById[movedTab.dstPanelId]
    movedTab.dstPanelId = D.NOID

    const outOfPanel =
      Utils.isTabsPanel(dstPanel) &&
      dstPanel.startTabIndex > -1 &&
      dstPanel.endTabIndex > -1 &&
      (dstPanel.startTabIndex > info.toIndex || dstPanel.endTabIndex + 1 < info.toIndex)

    if (!dstPanel || outOfPanel) {
      dstPanel = Sidebar.panelsById[toTab.panelId]
    }

    if (Utils.isTabsPanel(srcPanel) && Utils.isTabsPanel(dstPanel) && srcPanel.id !== dstPanel.id) {
      movedTab.panelId = dstPanel.id
      Sidebar.updateMediaStateOfPanelDebounced(100, movedTab.panelId, movedTab)
    }
  }

  Sidebar.recalcTabsPanels()

  let nativeTabsVisibilityUpdateNeeded = false

  // Calc tree levels and colorize branch
  if (Settings.state.tabsTree) {
    const toTabFolded = toTab.folded
    Tabs.updateTabsTree()

    if ((toTabFolded !== toTab.folded || detachedFoldedBranch) && Settings.state.hideFoldedTabs) {
      nativeTabsVisibilityUpdateNeeded = true
    }

    if (Settings.state.colorizeTabsBranches && tab.lvl > 0) {
      Tabs.setBranchColor(tab.id)
    }

    // Update custom color
    if (Settings.state.inheritCustomColor && tab.lvl > 0) {
      const parentTab = Tabs.byId[tab.parentId]
      if (parentTab && parentTab.customColor && parentTab.customColor !== tab.customColor) {
        tab.reactive.customColor = tab.customColor = parentTab.customColor
      }
    }
  }

  // Add badge urgency to new ancestors / panel
  if (tab.badgeUrgent) Tabs.propagateBadgeUrgency(tab)

  if (srcPanel) Sidebar.recalcVisibleTabs(srcPanel.id)
  if (dstPanel && dstPanel !== srcPanel) Sidebar.recalcVisibleTabs(dstPanel.id)

  if (movedTab.panelId !== Sidebar.activePanelId && movedTab.active) {
    Sidebar.activatePanel(movedTab.panelId)
    if (Settings.state.hideInact) nativeTabsVisibilityUpdateNeeded = true
  }

  Tabs.cacheTabsData()
  Tabs.saveTabData(movedTab.id)

  // Update succession
  Tabs.updateSuccessionDebounced(0)

  if (nativeTabsVisibilityUpdateNeeded) Tabs.updateNativeTabsVisibility()

  // Update filtered results
  if (Search.active) Search.searchDebounced(300)
}

const ignoreMoveEventsReasons = new Set<string>()

export function ignoreMoveEvents(state: boolean, reason: string) {
  if (state) ignoreMoveEventsReasons.add(reason)
  else ignoreMoveEventsReasons.delete(reason)
  _ignoreMoveEvents = ignoreMoveEventsReasons.size > 0
}

/**
 * Tabs.onDetached
 */
function onTabDetached(id: ID, info: browser.tabs.DetachInfo): void {
  if (info.oldWindowId !== Windows.id) return
  Tabs.checkSync()
  if (!Tabs.ready || Tabs.sorting) {
    Tabs.deferredEventHandling.push(() => onTabDetached(id, info))
    return
  }
  if (Tabs.ignoreTabsEvents) return
  if (Tabs.tabsReinitializing) return Tabs.reinitTabs()

  // Ignore this event if the tab is in `Tabs.detachingTabIds`
  // because it's already handled by Sidebery
  if (Tabs.detachingTabIds.has(id)) {
    Tabs.detachingTabIds.delete(id)
    return
  }

  const tab = Tabs.byId[id]
  if (tab) {
    tab.folded = false
    tab.reactive.folded = false
  }

  onTabRemoved(id, { windowId: Windows.id, isWindowClosing: false }, true)
}

/**
 * Tabs.onAttached
 */
const deferredActivationHandling = { id: D.NOID, cb: null as (() => void) | null }
async function onTabAttached(id: ID, info: browser.tabs.AttachInfo): Promise<void> {
  if (info.newWindowId !== Windows.id) return
  Tabs.checkSync()
  if (!Tabs.ready || Tabs.sorting) {
    Tabs.deferredEventHandling.push(() => onTabAttached(id, info))
    return
  }
  if (Tabs.ignoreTabsEvents) return
  if (Tabs.tabsReinitializing) return Tabs.reinitTabs()

  // Ignore this event if the tab is in `Tabs.attachingTabs`
  // because it's already handled by Sidebery
  const ai = Tabs.attachingTabs.findIndex(t => t.id === id)
  if (ai > -1) {
    Tabs.attachingTabs.splice(ai, 1)
    return
  }

  deferredActivationHandling.id = id
  const nativeTab = await browser.tabs.get(id)
  const tab = Tabs.mutateNativeTabToSideberyTab(nativeTab)

  tab.windowId = Windows.id
  tab.index = info.newPosition
  tab.panelId = D.NOID
  tab.reactive.sel = tab.sel = false

  Tabs.reactivateTab(tab)

  onTabCreated(tab, true)

  if (tab.active) {
    browser.tabs.update(tab.id, { active: true }).catch(err => {
      Logs.err('Tabs.onTabAttached: Cannot activate tab', err)
    })
  }

  if (Tabs.attachingTabs.length === 0 && Settings.state.hideFoldedTabs) {
    Tabs.updateNativeTabsVisibility()
  }

  deferredActivationHandling.id = D.NOID
}

let bufTabActivatedEventIndex = -1

/**
 * Tabs.onActivated
 */
function onTabActivated(info: browser.tabs.ActiveInfo): void {
  if (info.windowId !== Windows.id) return
  if (!Tabs.ready || waitForOtherReopenedTabsBuffer) {
    if (bufTabActivatedEventIndex !== -1) {
      Tabs.deferredEventHandling.splice(bufTabActivatedEventIndex, 1)
    }
    bufTabActivatedEventIndex = Tabs.deferredEventHandling.push(() => onTabActivated(info)) - 1
    return
  }
  bufTabActivatedEventIndex = -1
  if (Tabs.ignoreTabsEvents) return
  if (maybeRestoredTabsDataQuerying) return
  if (Tabs.tabsReinitializing) return Tabs.reinitTabs()

  // Logs.info('Tabs.onTabActivated', info.tabId)

  // Reset selection
  if (!DnD.isStarted) Selection.resetSelection()

  // Get new active tab
  const tab = Tabs.byId[info.tabId]
  if (!tab) {
    // Defer handling of this event
    if (deferredActivationHandling.id === info.tabId) {
      deferredActivationHandling.cb = () => onTabActivated(info)
      return
    }

    Tabs.setActiveId(info.tabId)
    return
  }

  const ts = Date.now()

  // Update previous active tab and store its id
  const prevActive = Tabs.byId[Tabs.activeId]
  if (prevActive) {
    prevActive.reactive.active = prevActive.active = false
    Tabs.writeActiveTabsHistory(prevActive, tab)
    prevActive.lastActivity = ts

    // Hide previously active tab if needed
    const hideFolded = Settings.state.hideFoldedTabs
    const hideFoldedParent = hideFolded && Settings.state.hideFoldedParent === 'any'
    const hideFoldedGroup = hideFolded && Settings.state.hideFoldedParent === 'group'
    if (
      prevActive?.folded &&
      !prevActive.pinned &&
      (hideFoldedParent || (hideFoldedGroup && prevActive.isGroup))
    ) {
      browser.tabs.hide?.(prevActive.id).catch(err => {
        Logs.err('Tabs.onTabActivated: Cannot hide prev active tab', err)
      })
    }
  }

  tab.reactive.active = tab.active = true

  if (Settings.state.tabsUnreadMark) {
    tab.reactive.unread = tab.unread = false
  }
  tab.lastAccessed = ts
  tab.lastActivity = undefined
  Tabs.setActiveId(info.tabId)

  const panel = Sidebar.panelsById[tab.panelId]
  if (!Utils.isTabsPanel(panel)) return

  // Update sticky tabs
  if (Settings.stickyTabs) {
    Tabs.calcStickyTabs(panel)
    if (prevActive && prevActive.panelId !== panel.id) {
      const prevPanel = Sidebar.panelsById[prevActive.panelId]
      if (Utils.isTabsPanel(prevPanel)) Tabs.resetStickyTabs(prevPanel)
    }
  }

  // Update succession
  Tabs.updateSuccessionDebounced(0)

  // Update badges
  if (tab.badgeUrgent) {
    Tabs.resetUrgencyAndValuelessBadge(tab)
    Tabs.propagateBadgeUrgency(tab)
  }

  // Switch to activated tab's panel
  const activePanel = Sidebar.panelsById[Sidebar.activePanelId]
  const switchPanel = Settings.state.switchPanelAfterSwitchingTab !== 'no'
  if (
    switchPanel &&
    (!tab.pinned || Settings.state.pinnedTabsPosition === 'panel') &&
    !activePanel?.lockedPanel &&
    !Sidebar.switchingLock
  ) {
    if (Settings.state.switchPanelAfterSwitchingTab === 'mouseleave' && Mouse.mouseIn) {
      if (activePanel.id !== tab.panelId) Sidebar.setSwitchOnMouseLeaveState(true)
    } else if (!Sidebar.subPanelActive) {
      Sidebar.activatePanel(panel.id)
    }
  }
  if ((!prevActive || prevActive.panelId !== tab.panelId) && Settings.state.hideInact) {
    Tabs.updateNativeTabsVisibility()
  }

  // Propagate access time to parent tabs for autoFolding feature
  if (
    Settings.state.tabsTree &&
    tab.parentId !== -1 &&
    Settings.state.autoFoldTabs &&
    Settings.state.autoFoldTabsExcept !== 'none'
  ) {
    let parent = Tabs.byId[tab.parentId]
    if (parent) {
      parent.childLastAccessed = tab.lastAccessed
      while ((parent = Tabs.byId[parent.parentId])) {
        parent.childLastAccessed = tab.lastAccessed
      }
    }
  }

  // Auto expand tabs group
  if (Settings.state.autoExpandTabs && tab.isParent && tab.folded && !DnD.isStarted) {
    let prevActiveChild = false
    Tabs.forEachDescendant(tab, t => {
      if (t.id === info.previousTabId) prevActiveChild = true
    })
    if (!prevActiveChild) Tabs.expTabsBranch(tab.id)
  }
  if (tab.invisible) {
    Tabs.expTabsBranch(tab.parentId)
  }
  Tabs.showSepGroupOf(tab)

  if (Settings.state.scrollPanelAfterSwitchingTab !== 'no' && !tab.pinned) {
    if (Settings.state.scrollPanelAfterSwitchingTab === 'mouseleave' && Mouse.mouseIn) {
      Sidebar.setScrollOnMouseLeaveState(true)
    } else Tabs.scrollToTabDebounced(3, tab.id, true)
  }

  // Close in-page preview
  if (Preview.state.status === Preview.Status.Open && Preview.state.mode === Preview.Mode.InPage) {
    Preview.closePreview()
  }

  // Reset fallback preview mode
  if (Settings.state.previewTabs && Preview.state.modeFallback) {
    Preview.resetMode()
  }

  // Do not reset search if configured so
  if (Search.active && Settings.state.searchTabSwitch && !Search.reactive.barIsFocused) {
    Search.tmpKeepSearchingOnOutsideExit(500)
  }
}
