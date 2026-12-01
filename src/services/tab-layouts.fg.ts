import * as T from 'src/types'
import { CONTAINER_ID, NOID } from 'src/defaults'
import { translate } from 'src/dict'
import * as Utils from 'src/utils'
import * as Logs from 'src/services/logs'
import * as Store from 'src/services/storage.fg'
import * as Sidebar from 'src/services/sidebar.fg'
import * as Windows from 'src/services/windows.fg'
import * as Tabs from 'src/services/tabs.fg'
import * as Notifications from 'src/services/notifications.fg'

const MAX_LAYOUTS = 50

export let list: T.TabLayout[] = []
export const setList = (l: T.TabLayout[]) => (list = l)

let applying = false

export async function load(): Promise<void> {
  const stored = await browser.storage.local.get<T.Stored>('tabLayouts').catch(() => undefined)
  list = stored?.tabLayouts ?? []
}

export function setupListeners(): void {
  Store.onKeyChange('tabLayouts', layouts => {
    list = layouts ?? []
  })
}

function layoutName(time: number): string {
  const d = new Date(time)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

export async function saveCurrentLayout(): Promise<void> {
  if (!Tabs.list.length) return

  const tabs: T.TabLayoutTab[] = []
  for (const tab of Tabs.list) {
    const lt: T.TabLayoutTab = { url: tab.url, title: tab.title }
    const panel = Sidebar.panelsById[tab.panelId]
    if (Utils.isTabsPanel(panel)) lt.panelName = panel.name
    if (tab.pinned) lt.pinned = true
    if (tab.lvl) lt.lvl = tab.lvl
    if (tab.folded) lt.folded = true
    if (tab.cookieStoreId !== CONTAINER_ID) lt.containerId = tab.cookieStoreId
    if (tab.customTitle) lt.customTitle = tab.customTitle
    if (tab.customColor) lt.customColor = tab.customColor
    if (tab.discarded) lt.discarded = true
    tabs.push(lt)
  }

  const time = Date.now()
  const layout: T.TabLayout = { id: Utils.uid(), name: layoutName(time), time, tabs }
  list = [layout, ...list]
  if (list.length > MAX_LAYOUTS) list.length = MAX_LAYOUTS
  await Store.set({ tabLayouts: Utils.clone(list) })
  Notifications.notify({ title: translate('notif.tab_layout_saved'), details: layout.name })
}

export async function removeLayout(id: ID): Promise<void> {
  list = list.filter(l => l.id !== id)
  await Store.set({ tabLayouts: Utils.clone(list) })
  Notifications.notify({ title: translate('notif.tab_layout_deleted') })
}

export async function applyLayout(id: ID): Promise<void> {
  const layout = list.find(l => l.id === id)
  if (!layout || !layout.tabs.length || applying) return
  applying = true

  try {
    // Never close Sidebery's own pages (group, setup, the sidebar opened as a tab)
    const oldIds = Tabs.list.filter(t => !t.internal).map(t => t.id)
    const firstTabsPanel = Sidebar.panels.find(p => Utils.isTabsPanel(p)) as T.TabsPanel | undefined
    if (!firstTabsPanel) return

    // Create the tabs in layout order, appended at the end of the window
    const createdIds: (ID | undefined)[] = []
    let firstCreatedId: ID | undefined
    for (const lt of layout.tabs) {
      const url = Utils.sanitizeUrl(lt.url, lt.title) ?? lt.url
      const conf: browser.tabs.CreateProperties = {
        windowId: Windows.id,
        url,
        active: false,
      }
      if (lt.pinned) conf.pinned = true
      if (lt.containerId) conf.cookieStoreId = lt.containerId
      if (lt.discarded && !url.startsWith('about:')) {
        conf.discarded = true
        conf.title = lt.title
      }

      const nativeTab = await browser.tabs.create(conf).catch(err => {
        Logs.err('TabLayouts.applyLayout: Cannot create tab:', err)
        return undefined
      })
      if (!nativeTab?.id) {
        createdIds.push(undefined)
        continue
      }
      // Wait until Sidebery processed the creation
      for (let i = 0; i < 40 && !Tabs.byId[nativeTab.id]; i++) await Utils.sleep(50)
      createdIds.push(nativeTab.id)
      firstCreatedId = firstCreatedId ?? nativeTab.id
    }

    // Restore the tree: set parents, then let Sidebery rebuild lvls
    const idsByLvl: Record<number, ID> = {}
    for (let i = 0; i < layout.tabs.length; i++) {
      const lt = layout.tabs[i]
      const newId = createdIds[i]
      if (!lt || !newId) continue
      const tab = Tabs.byId[newId]
      if (!tab) continue
      idsByLvl[lt.lvl ?? 0] = newId

      const parentId = lt.lvl ? (idsByLvl[lt.lvl - 1] ?? NOID) : NOID
      if (parentId !== NOID && Tabs.byId[parentId]) {
        tab.parentId = parentId
        browser.tabs.update(newId, { openerTabId: parentId }).catch(() => {})
      }
    }
    Tabs.updateTabsTree()

    // Restore panels by name (best effort: named panel must exist)
    for (let i = 0; i < layout.tabs.length; i++) {
      const lt = layout.tabs[i]
      const newId = createdIds[i]
      if (!lt?.panelName || lt.pinned || !newId) continue
      const tab = Tabs.byId[newId]
      const dstPanel = Sidebar.panels.find(p => Utils.isTabsPanel(p) && p.name === lt.panelName)
      if (!tab || !Utils.isTabsPanel(dstPanel) || tab.panelId === dstPanel.id) continue
      const srcPanel = Sidebar.panelsById[tab.panelId]
      if (!Utils.isTabsPanel(srcPanel)) continue
      await Tabs.move(
        [{ id: newId, panelId: tab.panelId }],
        {
          windowId: Windows.id,
          panelId: srcPanel.id,
        },
        {
          windowId: Windows.id,
          panelId: dstPanel.id,
          index: dstPanel.nextTabIndex,
        }
      ).catch(err => Logs.err('TabLayouts.applyLayout: Cannot move tab to its panel:', err))
      for (let j = 0; j < 40 && Tabs.byId[newId]?.panelId !== dstPanel.id; j++)
        await Utils.sleep(50)
    }

    // Fold the branches that were folded when the layout was saved
    await Utils.sleep(300)
    for (let i = 0; i < layout.tabs.length; i++) {
      const lt = layout.tabs[i]
      const newId = createdIds[i]
      if (!lt?.folded || !newId) continue
      const tab = Tabs.byId[newId]
      if (tab?.isParent && !tab.folded) Tabs.foldTabsBranch(newId)
    }

    // Colors and titles last, after Sidebery's create-handlers have settled, so they persist
    for (let i = 0; i < layout.tabs.length; i++) {
      const lt = layout.tabs[i]
      const newId = createdIds[i]
      if (!lt || !newId) continue
      const tab = Tabs.byId[newId]
      if (!tab) continue
      if (lt.customColor) Tabs.setCustomColor([newId], lt.customColor)
      if (lt.customTitle) {
        tab.customTitle = lt.customTitle
        Tabs.renderTitle(tab)
      }
    }
    for (const newId of createdIds) {
      if (newId) Tabs.saveTabData(newId, true)
    }
    Tabs.cacheTabsData()

    if (oldIds.length) {
      await browser.tabs.remove(oldIds).catch(err => {
        Logs.err('TabLayouts.applyLayout: Cannot remove old tabs:', err)
      })
    }

    if (firstCreatedId) {
      await browser.tabs.update(firstCreatedId, { active: true }).catch(() => {})
    }

    Notifications.notify({ title: translate('notif.tab_layout_loaded'), details: layout.name })
  } finally {
    applying = false
  }
}
