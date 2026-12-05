import * as T from 'src/types'
import * as Utils from 'src/utils'
import * as Logs from 'src/services/logs'
import * as Settings from 'src/services/settings'
import * as Sidebar from 'src/services/sidebar.fg'
import * as Windows from 'src/services/windows.fg'
import * as Tabs from 'src/services/tabs.fg'

/**
 * Turn a multi-selection into a pinned section: the first selected tab is pinned as the
 * section header, the rest are nested under it. The pinned list then draws them as one
 * collapsible branch (fold the header to collapse the section).
 */
export async function pinAsSection(tabIds: ID[]): Promise<void> {
  if (!Settings.state.tabsTree) return
  Tabs.sortTabIds(tabIds)
  const tabs = tabIds.map(id => Tabs.byId[id]).filter((t): t is T.Tab => !!t)
  if (tabs.length < 2) return
  const header = tabs[0]

  // Only the header is pinned; children of a pinned tab are always normal tabs
  for (const tab of tabs.slice(1)) {
    if (tab.pinned) {
      await browser.tabs.update(tab.id, { pinned: false }).catch(err => {
        Logs.err('Tabs.pinAsSection: Cannot unpin tab:', err)
      })
    }
  }
  if (!header.pinned) {
    Tabs.openGroupOnPin(header.id)
    await browser.tabs.update(header.id, { pinned: true }).catch(err => {
      Logs.err('Tabs.pinAsSection: Cannot pin the header tab:', err)
    })
    for (let i = 0; i < 40 && !Tabs.byId[header.id]?.pinned; i++) await Utils.sleep(50)
  }

  // The branch renders in the header's panel in the panel layout, else in the active panel
  let dstPanel: T.Panel | undefined = Sidebar.panelsById[header.panelId]
  if (Settings.state.pinnedTabsPosition !== 'panel' || !Utils.isTabsPanel(dstPanel)) {
    dstPanel = Sidebar.panelsById[Sidebar.activePanelId]
  }
  if (!Utils.isTabsPanel(dstPanel)) dstPanel = Sidebar.panels.find(Utils.isTabsPanel)
  if (!Utils.isTabsPanel(dstPanel)) return

  const headerTab = Tabs.byId[header.id]
  if (!headerTab) return
  // The panel's first normal tab: right after the header is a pinned tab unless the header is the last one
  const dst: T.DstPlaceInfo = {
    windowId: Windows.id,
    panelId: dstPanel.id,
    parentId: headerTab.id,
    index: dstPanel.startTabIndex,
  }
  await Tabs.move(tabs.slice(1), {}, dst).catch(err => {
    Logs.err('Tabs.pinAsSection: Cannot nest tabs under the header:', err)
  })

  Tabs.updateTabsTree()
  for (const tab of tabs) Tabs.saveTabData(tab.id, true)
  Tabs.cacheTabsData()
}
