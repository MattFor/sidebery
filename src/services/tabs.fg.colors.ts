import { NOID } from 'src/defaults'
import * as Utils from 'src/utils'
import * as Containers from 'src/services/containers.fg'
import * as Settings from 'src/services/settings'
import * as Tabs from 'src/services/tabs.fg'

export function colorizeTabs(): void {
  for (const tab of Tabs.list) {
    colorizeTab(tab.id)
  }
}

const colorizeTabTimeouts: Record<ID, number> = {}
export function colorizeTabDebounced(tabId: ID, delayMS = 500): void {
  clearTimeout(colorizeTabTimeouts[tabId])
  colorizeTabTimeouts[tabId] = setTimeout(() => {
    delete colorizeTabTimeouts[tabId]
    colorizeTab(tabId)
  }, delayMS)
}

export function colorizeTab(tabId: ID): void {
  const tab = Tabs.byId[tabId]
  if (!tab) return

  let srcStr, color
  if (Settings.state.colorizeTabsSrc === 'domain') {
    srcStr = Utils.getHostname(tab.url)
    color = Utils.colorFromString(srcStr, 60)
  } else {
    const container = Containers.reactive.byId[tab.cookieStoreId]
    if (container) {
      color = Containers.colorsByName[container.color]
    } else {
      color = null
    }
  }

  tab.reactive.color = color
}

export function colorizeBranches(): void {
  for (const tab of Tabs.list) {
    if (tab.isParent && tab.lvl === 0) colorizeBranch(tab.id)
  }
}

export function colorizeBranch(rootId: ID): void {
  const rootTab = Tabs.byId[rootId]
  if (!rootTab || rootTab.lvl > 0) return

  let srcStr
  if (Settings.state.colorizeTabsBranchesSrc === 'url') {
    srcStr = rootTab.url
  } else {
    srcStr = Utils.getHostname(rootTab.url)
  }

  const color = Utils.colorFromString(srcStr, 60)
  rootTab.reactive.branchColor = color

  Tabs.forEachDescendant(rootTab, tab => {
    tab.reactive.branchColor = color
  })
}

export function setBranchColor(tabId: ID): void {
  const tab = Tabs.byId[tabId]
  if (!tab) return
  if (tab.parentId === NOID) {
    if (tab.isParent) Tabs.colorizeBranch(tab.id)
    else {
      if (tab.reactive.branchColor) tab.reactive.branchColor = null
    }
    return
  }

  let parent = Tabs.byId[tab.parentId]
  while (parent && parent.parentId !== NOID) {
    parent = Tabs.byId[parent.parentId]
  }
  if (!parent) return

  if (parent.reactive.branchColor) {
    tab.reactive.branchColor = parent.reactive.branchColor
  } else {
    Tabs.colorizeBranch(parent.id)
  }
}

export function setCustomColor(tabIds: ID[], color: string): void {
  Tabs.sortTabIds(tabIds)

  for (const id of tabIds) {
    const tab = Tabs.byId[id]
    if (!tab) continue

    tab.customColor = color !== 'toolbar' ? color : undefined
    tab.reactive.customColor = tab.customColor ?? null

    Tabs.saveTabData(tab.id)
  }

  Tabs.cacheTabsData()
}

/**
 * fork: a color set by hand. Where child tabs inherit it, the tabs under a parent that have no
 * color or its old one take the new one, as in a group. 'toolbar' leaves them as they are.
 */
export function colorTrees(tabIds: ID[], color: string): void {
  const ids = new Set(tabIds)
  if (color !== 'toolbar' && Settings.state.tabsTree && Settings.state.inheritCustomColor) {
    for (const id of tabIds) {
      const root = Tabs.byId[id]
      if (!root?.isParent) continue
      for (const t of Tabs.getBranch(root, false)) {
        if (!t.customColor || t.customColor === root.customColor) ids.add(t.id)
      }
    }
  }
  setCustomColor([...ids], color)
}

/**
 * Opens the system color picker; the tabs take the color picked
 */
export function pickCustomColor(tabIds: ID[]): void {
  Utils.pickColor(Tabs.byId[tabIds[0]]?.customColor, color => colorTrees(tabIds, color))
}
