import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { PanelType } from 'src/enums'
import type { Tab } from 'src/types'
import * as D from 'src/defaults'
import * as Tabs from 'src/services/tabs.fg'
import * as Sidebar from 'src/services/sidebar.fg'
import * as Settings from 'src/services/settings'
import * as Selection from 'src/services/selection.fg'
import * as Windows from 'src/services/windows.fg'
import * as Keybindings from 'src/services/keybindings.fg'
import { tabsMenuOptions } from 'src/services/menu.fg.options.tabs'
import { setupExternalFolds } from 'src/services/folds.external.fg'
import { addMTab, resetMTabs, setDefaultMTabPanel } from 'src/defaults/mocks.tabs.fg'
import { addMPanel, resetMSidebar } from 'src/defaults/mocks.sidebar.fg'

describe('Pinned tabs tree folding', () => {
  let setTabValueMock: ReturnType<typeof vi.fn>
  let tabsUpdateMock: ReturnType<typeof vi.fn>
  let tabsHideMock: ReturnType<typeof vi.fn>
  let tabsShowMock: ReturnType<typeof vi.fn>
  let moveInSuccessionMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    Settings.resetSettings()
    Settings.state.tabsTree = true
    Settings.state.pinnedTabsPosition = 'panel'

    setTabValueMock = vi.fn(() => Promise.resolve())
    tabsUpdateMock = vi.fn(() => Promise.resolve({}))
    tabsHideMock = vi.fn(() => Promise.resolve())
    tabsShowMock = vi.fn(() => Promise.resolve())
    moveInSuccessionMock = vi.fn(() => Promise.resolve())
    ;(browser as any).sessions = { setTabValue: setTabValueMock }
    ;(browser.tabs as any).update = tabsUpdateMock
    ;(browser.tabs as any).hide = tabsHideMock
    ;(browser.tabs as any).show = tabsShowMock
    ;(browser.tabs as any).moveInSuccession = moveInSuccessionMock
  })

  afterEach(() => {
    Tabs.cancelCachingTabsData()
    Tabs.cancelSavingTabData()
    Tabs.setReady(false)
    Tabs.setPinned([])
    Tabs.reactive.pinnedIds = []
    resetMTabs()
    resetMSidebar()
    Selection.resetSelection()
    Windows.setCurrentId(D.NOID)
    Settings.resetSettings()
  })

  function setupPanel(id = 'p1') {
    const panel = addMPanel({ type: PanelType.tabs, id })
    if (!panel || panel.type !== PanelType.tabs) throw new Error('expected tabs panel')
    Sidebar.reactive.nav = [...Sidebar.nav]
    setDefaultMTabPanel(id)
    Sidebar.setActivePanelId(id)
    return panel
  }

  test('updateTabsTree keeps pinned parent and links children without corrupting siblings', () => {
    const panel = setupPanel('p1')
    const p1 = addMTab({ id: 1, pinned: true })
    const p2 = addMTab({ id: 2, pinned: true })
    const n1 = addMTab({ id: 3 })
    const c1 = addMTab({ id: 4, parentId: 1 })
    const c1a = addMTab({ id: 5, parentId: 4 })
    const c2 = addMTab({ id: 6, parentId: 2 })

    Sidebar.recalcTabsPanels()
    Tabs.updateTabsTree()
    Sidebar.recalcVisibleTabs()

    expect(p1.isParent).toBe(true)
    expect(p1.reactive.isParent).toBe(true)
    expect(p2.isParent).toBe(true)
    expect(p2.reactive.isParent).toBe(true)

    expect(n1.parentId).toBe(-1)
    expect(n1.lvl).toBe(0)
    expect(c1.parentId).toBe(1)
    expect(c1.lvl).toBe(0)
    expect(c1.isParent).toBe(true)
    expect(c1a.parentId).toBe(4)
    expect(c1a.lvl).toBe(1)
    expect(c2.parentId).toBe(2)
    expect(c2.lvl).toBe(0)

    expect(Tabs.getBranch(p1, false).map(t => t.id)).toStrictEqual([4, 5])
    expect(Tabs.getBranch(p2, false).map(t => t.id)).toStrictEqual([6])
    expect(Tabs.getBranch(n1, false).map(t => t.id)).toStrictEqual([])
    expect(Tabs.getBranchLen(p1.id)).toBe(2)
    expect(Tabs.getBranchLen(p2.id)).toBe(1)
    expect(panel.reactive.visibleTabIds).toStrictEqual([3, 4, 5, 6])
  })

  test('foldTabsBranch hides pinned descendants in panel and expTabsBranch shows them again', () => {
    const panel = setupPanel('p1')
    const p1 = addMTab({ id: 1, pinned: true })
    const p2 = addMTab({ id: 2, pinned: true })
    const n1 = addMTab({ id: 3 })
    const c1 = addMTab({ id: 4, parentId: 1 })
    const c1a = addMTab({ id: 5, parentId: 4, active: true })
    const c2 = addMTab({ id: 6, parentId: 2 })

    Sidebar.recalcTabsPanels()
    Tabs.updateTabsTree()
    Sidebar.recalcVisibleTabs()

    Tabs.foldTabsBranch(p1.id)

    expect(p1.folded).toBe(true)
    expect(p1.reactive.folded).toBe(true)
    expect(p1.reactive.branchLen).toBe(2)
    expect(c1.invisible).toBe(true)
    expect(c1a.invisible).toBe(true)
    expect(n1.invisible).toBe(false)
    expect(c2.invisible).toBe(false)
    expect(panel.reactive.visibleTabIds).toStrictEqual([3, 6])
    // Active descendant switches focus back to the pinned parent
    expect(tabsUpdateMock).toHaveBeenCalledWith(p1.id, { active: true })
    // Fold state is saved to session storage
    expect(setTabValueMock).toHaveBeenCalledWith(
      p1.id,
      'data',
      expect.objectContaining({ id: p1.id, folded: true })
    )

    Tabs.expTabsBranch(p1.id)

    expect(p1.folded).toBe(false)
    expect(p1.reactive.folded).toBe(false)
    expect(c1.invisible).toBe(false)
    expect(c1a.invisible).toBe(false)
    expect(panel.reactive.visibleTabIds).toStrictEqual([3, 4, 5, 6])
    expect(setTabValueMock).toHaveBeenLastCalledWith(
      p1.id,
      'data',
      expect.objectContaining({ id: p1.id, folded: false })
    )
  })

  test('expTabsBranch preserves nested folded sub-branches under a pinned parent', () => {
    const panel = setupPanel('p1')
    const p1 = addMTab({ id: 1, pinned: true })
    const c1 = addMTab({ id: 2, parentId: 1 })
    const c1a = addMTab({ id: 3, parentId: 2 })

    Sidebar.recalcTabsPanels()
    Tabs.updateTabsTree()
    Sidebar.recalcVisibleTabs()

    Tabs.foldTabsBranch(c1.id)
    expect(c1.folded).toBe(true)
    expect(c1a.invisible).toBe(true)

    Tabs.foldTabsBranch(p1.id)
    expect(p1.folded).toBe(true)
    expect(p1.reactive.branchLen).toBe(2)
    expect(panel.reactive.visibleTabIds).toStrictEqual([])

    Tabs.expTabsBranch(p1.id)
    expect(p1.folded).toBe(false)
    expect(c1.invisible).toBe(false)
    expect(c1.folded).toBe(true)
    expect(c1a.invisible).toBe(true)
    expect(panel.reactive.visibleTabIds).toStrictEqual([2])
  })

  test('foldTabsBranch never calls browser.tabs.hide on a pinned parent', () => {
    Settings.state.hideFoldedTabs = true
    Settings.state.hideFoldedParent = 'any'
    setupPanel('p1')
    const p1 = addMTab({ id: 1, pinned: true })
    addMTab({ id: 2, parentId: 1 })

    Sidebar.recalcTabsPanels()
    Tabs.updateTabsTree()
    Sidebar.recalcVisibleTabs()

    Tabs.foldTabsBranch(p1.id)
    expect(tabsHideMock).toHaveBeenCalledTimes(1)
    expect(tabsHideMock).toHaveBeenCalledWith([2])

    Tabs.expTabsBranch(p1.id)
    expect(tabsShowMock).toHaveBeenCalledTimes(1)
    expect(tabsShowMock).toHaveBeenCalledWith([2])
  })

  test('restored folded state on a pinned parent survives updateTabsTree and clears if childless', () => {
    const panel = setupPanel('p1')
    const p1 = addMTab({ id: 1, pinned: true, folded: true })
    const p2 = addMTab({ id: 2, pinned: true, folded: true })
    const c1 = addMTab({ id: 3, parentId: 1 })
    const c1a = addMTab({ id: 4, parentId: 3 })

    Sidebar.recalcTabsPanels()
    Tabs.updateTabsTree()
    Sidebar.recalcVisibleTabs()

    expect(p1.isParent).toBe(true)
    expect(p1.folded).toBe(true)
    expect(p1.reactive.folded).toBe(true)
    expect(p1.reactive.branchLen).toBe(2)
    expect(c1.invisible).toBe(true)
    expect(c1a.invisible).toBe(true)
    expect(panel.reactive.visibleTabIds).toStrictEqual([])

    // Pinned tab without children has stale folded flag cleared
    expect(p2.isParent).toBe(false)
    expect(p2.folded).toBe(false)
    expect(p2.reactive.folded).toBe(false)
    expect(p2.reactive.branchLen).toBe(0)
  })

  test('toggleBranch toggles pinned parent from itself or from a child, and ignores childless pins', () => {
    const panel = setupPanel('p1')
    const p1 = addMTab({ id: 1, pinned: true })
    const p2 = addMTab({ id: 2, pinned: true })
    const c1 = addMTab({ id: 3, parentId: 1 })

    Sidebar.recalcTabsPanels()
    Tabs.updateTabsTree()
    Sidebar.recalcVisibleTabs()

    // Childless pinned tab cannot be folded
    Tabs.toggleBranch(p2.id)
    expect(p2.folded).toBe(false)

    // Toggle via pinned parent id
    Tabs.toggleBranch(p1.id)
    expect(p1.folded).toBe(true)
    expect(panel.reactive.visibleTabIds).toStrictEqual([])

    // Toggle via child id resolves to parent and expands it
    Tabs.toggleBranch(c1.id)
    expect(p1.folded).toBe(false)
    expect(panel.reactive.visibleTabIds).toStrictEqual([3])
  })

  test('autoFoldTabs does not fold a pinned parent or its own children during expand', () => {
    Settings.state.autoFoldTabs = true
    setupPanel('p1')
    const p1 = addMTab({ id: 1, pinned: true })
    const p2 = addMTab({ id: 2, pinned: true })
    const c1 = addMTab({ id: 3, parentId: 1 })
    const c1a = addMTab({ id: 4, parentId: 3 })
    const c2 = addMTab({ id: 5, parentId: 2 })

    Sidebar.recalcTabsPanels()
    Tabs.updateTabsTree()
    Sidebar.recalcVisibleTabs()

    Tabs.foldTabsBranch(p1.id)
    Tabs.expTabsBranch(p1.id)

    expect(p1.folded).toBe(false)
    expect(c1.folded).toBe(false)
    expect(c1.invisible).toBe(false)
    expect(c1a.invisible).toBe(false)
    // Sibling pinned branch p2 is auto-folded
    expect(p2.folded).toBe(true)
    expect(c2.invisible).toBe(true)

    // Expanding nested child c1 must not auto-fold its own pinned parent p1
    Tabs.foldTabsBranch(c1.id)
    Tabs.expTabsBranch(c1.id)
    expect(p1.folded).toBe(false)
    expect(c1.folded).toBe(false)
    expect(c1.invisible).toBe(false)
    expect(c1a.invisible).toBe(false)
  })

  test('global pinnedTabsPosition allows folding children in another panel', () => {
    Settings.state.pinnedTabsPosition = 'top'
    const p1Panel = setupPanel('p1')
    const p2Panel = addMPanel({ type: PanelType.tabs, id: 'p2' })
    if (!p2Panel || p2Panel.type !== PanelType.tabs) throw new Error('expected tabs panel')

    const pin = addMTab({ id: 1, pinned: true, panelId: p1Panel.id })
    const n1 = addMTab({ id: 2, panelId: p1Panel.id })
    const c1 = addMTab({ id: 3, panelId: p2Panel.id, parentId: 1 })
    const c1a = addMTab({ id: 4, panelId: p2Panel.id, parentId: 3 })

    Sidebar.recalcTabsPanels()
    Tabs.updateTabsTree()
    Sidebar.recalcVisibleTabs()

    expect(pin.isParent).toBe(true)
    expect(p2Panel.reactive.visibleTabIds).toStrictEqual([3, 4])

    Tabs.foldTabsBranch(pin.id)
    expect(pin.folded).toBe(true)
    expect(pin.reactive.branchLen).toBe(2)
    expect(p1Panel.reactive.visibleTabIds).toStrictEqual([2])
    expect(p2Panel.reactive.visibleTabIds).toStrictEqual([])

    Tabs.expTabsBranch(pin.id)
    expect(pin.folded).toBe(false)
    expect(p2Panel.reactive.visibleTabIds).toStrictEqual([3, 4])

    // Switching back to per-panel pinned tabs detaches cross-panel children
    Tabs.foldTabsBranch(pin.id)
    Settings.state.pinnedTabsPosition = 'panel'
    Sidebar.recalcTabsPanels()
    Tabs.updateTabsTree()
    Sidebar.recalcVisibleTabs()

    expect(pin.isParent).toBe(false)
    expect(pin.folded).toBe(false)
    expect(c1.parentId).toBe(-1)
    expect(c1.invisible).toBe(false)
    expect(c1a.invisible).toBe(false)
    expect(p2Panel.reactive.visibleTabIds).toStrictEqual([3, 4])
  })

  test('getParentForNewTab attaches new tab to pinned opener unless pinnedAutoGroup is enabled', () => {
    const panel = setupPanel('p1')
    const p1 = addMTab({ id: 1, pinned: true })

    expect(Tabs.getParentForNewTab(panel, { openerTabId: p1.id })).toBe(p1.id)

    Settings.state.pinnedAutoGroup = true
    expect(Tabs.getParentForNewTab(panel, { openerTabId: p1.id })).toBeUndefined()

    Settings.state.pinnedAutoGroup = false
    Settings.state.tabsTree = false
    expect(Tabs.getParentForNewTab(panel, { openerTabId: p1.id })).toBeUndefined()
  })

  test('with pinnedChildTabs off a tab opened from a pinned tab is placed as upstream places it', () => {
    const panel = setupPanel('p1')
    const p1 = addMTab({ id: 1, pinned: true })
    const p2Panel = setupPanel('p2')
    // a link opened from pinned tab 1 while panel p2 is active
    const link = { openerTabId: p1.id, index: 1 } as Tab
    expect(Tabs.getParentForNewTab(panel, link)).toBe(p1.id)
    expect(Tabs.getPanelForNewTab(link)).toBe(panel)

    Settings.state.pinnedChildTabs = false
    expect(Tabs.getParentForNewTab(panel, link)).toBeUndefined()
    // moveNewTabPin 'start': the active panel
    expect(Tabs.getPanelForNewTab(link)).toBe(p2Panel)

    // "New child tab" still nests
    ;(browser.tabs as any).create = vi.fn(() => Promise.resolve({}))
    Tabs.createChildTab(p1.id)
    expect([...Tabs.newTabPropsByIndex.values()]).toStrictEqual([{ parentId: 1, panelId: 'p1' }])
    Tabs.newTabPropsByIndex.clear()
  })

  test('collapseInactiveBranches menu option folds inactive pinned branches and keeps active branch open', () => {
    const panel = setupPanel('p1')
    const p1 = addMTab({ id: 1, pinned: true })
    const p2 = addMTab({ id: 2, pinned: true })
    const c1 = addMTab({ id: 3, parentId: 1 })
    const c2 = addMTab({ id: 4, parentId: 2, active: true })

    Sidebar.recalcTabsPanels()
    Tabs.updateTabsTree()
    Sidebar.recalcVisibleTabs()

    Selection.selectNavItem(panel.id)
    const opt = tabsMenuOptions.collapseInactiveBranches()
    expect(opt).toBeDefined()
    expect(Array.isArray(opt)).toBe(false)
    if (!opt || Array.isArray(opt)) return
    expect(opt.inactive).toBeFalsy()

    opt.onClick?.()

    expect(p1.folded).toBe(true)
    expect(c1.invisible).toBe(true)
    // p2 is the ancestor of active tab c2, so it stays expanded
    expect(p2.folded).toBe(false)
    expect(c2.invisible).toBe(false)
    expect(panel.reactive.visibleTabIds).toStrictEqual([4])
  })

  test('flattenTabs detaches children from a pinned parent and resets pinned parent flags', () => {
    const panel = setupPanel('p1')
    const p1 = addMTab({ id: 1, pinned: true })
    const c1 = addMTab({ id: 2, parentId: 1 })
    const c1a = addMTab({ id: 3, parentId: 2 })

    Sidebar.recalcTabsPanels()
    Tabs.updateTabsTree()
    Sidebar.recalcVisibleTabs()

    Tabs.foldTabsBranch(p1.id)
    Tabs.flattenTabs([p1.id])

    expect(p1.isParent).toBe(false)
    expect(p1.folded).toBe(false)
    expect(c1.parentId).toBe(-1)
    expect(c1.invisible).toBe(false)
    expect(c1a.parentId).toBe(-1)
    expect(c1a.invisible).toBe(false)
    expect(panel.reactive.visibleTabIds).toStrictEqual([2, 3])
  })

  test('a fold that hides the tab in front loads no unloaded parent', () => {
    setupPanel('p1')
    const parent = addMTab({ id: 1, discarded: true })
    addMTab({ id: 2, parentId: 1, active: true })
    Sidebar.recalcTabsPanels()
    Tabs.updateTabsTree()

    Tabs.foldTabsBranch(1)
    expect(parent.folded).toBe(true)
    expect(tabsUpdateMock).not.toHaveBeenCalledWith(1, { active: true })

    Tabs.expTabsBranch(1)
    parent.discarded = false
    Tabs.foldTabsBranch(1)
    expect(tabsUpdateMock).toHaveBeenCalledWith(1, { active: true })
  })

  test('folded tabs unload after the delay, in use or playing ones later', () => {
    vi.useFakeTimers()
    const discard = vi.fn((_: ID[]) => Promise.resolve())
    ;(browser.tabs as any).discard = discard
    Object.assign(Settings.state, { discardFolded: true, discardFoldedDelay: 30 })
    Settings.state.discardFoldedDelayUnit = 'min'
    setupPanel('p1')
    const old = Date.now() - 1000
    addMTab({ id: 1, lastAccessed: old })
    addMTab({ id: 2, parentId: 1, lastAccessed: old })
    const loud = addMTab({ id: 3, parentId: 1, lastAccessed: old, audible: true })
    const used = addMTab({ id: 4, parentId: 1, lastAccessed: old })
    // folded from the start: its delay begins at the first look
    addMTab({ id: 5, lastAccessed: old, folded: true })
    addMTab({ id: 6, parentId: 5, lastAccessed: old })
    Sidebar.recalcTabsPanels()
    Tabs.updateTabsTree()
    const tick = setInterval(Tabs.unloadFoldedBranches, 30_000)
    const unloaded = () => discard.mock.calls.flatMap(c => c[0])

    Tabs.foldTabsBranch(1)
    vi.advanceTimersByTime(20 * 60_000)
    used.lastActivity = Date.now()
    vi.advanceTimersByTime(9 * 60_000)
    expect(unloaded()).toStrictEqual([])
    vi.advanceTimersByTime(2 * 60_000)
    expect(new Set(unloaded())).toStrictEqual(new Set([2, 6]))
    loud.audible = false
    vi.advanceTimersByTime(20 * 60_000)
    expect(new Set(unloaded())).toStrictEqual(new Set([2, 3, 4, 6]))
    clearInterval(tick)
    vi.useRealTimers()
  })

  test('pinTabs preserves children under the pinned tab', () => {
    setupPanel('p1')
    const t1 = addMTab({ id: 1 })
    const c1 = addMTab({ id: 2, parentId: 1 })

    Sidebar.recalcTabsPanels()
    Tabs.updateTabsTree()

    Tabs.pinTabs([t1.id])
    expect(c1.parentId).toBe(t1.id)
    expect(tabsUpdateMock).toHaveBeenCalledWith(t1.id, { pinned: true })
  })

  test('external fold door reports and controls pinned parent folds', async () => {
    let listener: ((msg: any) => Promise<unknown> | undefined) | undefined
    ;(browser.runtime as any).onMessageExternal = {
      addListener: (fn: (msg: any) => Promise<unknown> | undefined) => {
        listener = fn
      },
    }

    const panel = setupPanel('p1')
    Windows.setCurrentId(10)
    const p1 = addMTab({ id: 1, pinned: true })
    const p2 = addMTab({ id: 2, pinned: true })
    const c1 = addMTab({ id: 3, parentId: 1 })

    Sidebar.recalcTabsPanels()
    Tabs.updateTabsTree()
    Sidebar.recalcVisibleTabs()
    Tabs.setReady(true)

    setupExternalFolds()
    expect(listener).toBeDefined()
    if (!listener) return

    // Initially no folded branches
    await expect(listener({ type: 'sidebery-folds', windowId: 10 })).resolves.toStrictEqual([])

    // Fold pinned parent p1 through the fold door
    await expect(listener({ type: 'sidebery-fold', tabId: p1.id, folded: true })).resolves.toBe(
      true
    )
    expect(p1.folded).toBe(true)
    expect(c1.invisible).toBe(true)
    expect(panel.reactive.visibleTabIds).toStrictEqual([])
    await expect(listener({ type: 'sidebery-folds', windowId: 10 })).resolves.toStrictEqual([p1.id])

    // Childless pinned tab p2 cannot be folded
    await expect(listener({ type: 'sidebery-fold', tabId: p2.id, folded: true })).resolves.toBe(
      false
    )
    expect(p2.folded).toBe(false)

    // Expand pinned parent p1 through the fold door
    await expect(listener({ type: 'sidebery-fold', tabId: p1.id, folded: false })).resolves.toBe(
      true
    )
    expect(p1.folded).toBe(false)
    expect(c1.invisible).toBe(false)
    expect(panel.reactive.visibleTabIds).toStrictEqual([3])
    await expect(listener({ type: 'sidebery-folds', windowId: 10 })).resolves.toStrictEqual([])
  })

  test('keyboard shortcuts fold, expand, toggle, and outdent pinned branches', () => {
    let onCmd: ((name: string) => void) | undefined
    let onFocusChanged: ((winId: number) => void) | undefined
    ;(browser.commands as any).onCommand = {
      addListener: (fn: (name: string) => void) => (onCmd = fn),
      removeListener: vi.fn(),
    }
    ;(browser.windows as any).onCreated = { addListener: vi.fn(), removeListener: vi.fn() }
    ;(browser.windows as any).onRemoved = { addListener: vi.fn(), removeListener: vi.fn() }
    ;(browser.windows as any).onFocusChanged = {
      addListener: (fn: (winId: number) => void) => (onFocusChanged = fn),
      removeListener: vi.fn(),
    }

    Windows.setCurrentId(10)
    Windows.setupWindowsListeners()
    onFocusChanged?.(10)
    Keybindings.setupListeners()
    for (const name of [
      'fold_branch',
      'expand_branch',
      'toggle_branch',
      'fold_inact_branches',
      'tabs_outdent',
    ]) {
      Keybindings.reactive.byName[name] = { name, shortcut: '', error: '', focus: false }
    }

    const panel = setupPanel('p1')
    const p1 = addMTab({ id: 1, pinned: true, active: true })
    const p2 = addMTab({ id: 2, pinned: true })
    const c1 = addMTab({ id: 3, parentId: 1 })
    const c2 = addMTab({ id: 4, parentId: 2 })

    Sidebar.recalcTabsPanels()
    Tabs.updateTabsTree()
    Sidebar.recalcVisibleTabs()

    // fold_branch on active pinned parent p1
    onCmd?.('fold_branch')
    expect(p1.folded).toBe(true)
    expect(c1.invisible).toBe(true)

    // expand_branch on active pinned parent p1
    onCmd?.('expand_branch')
    expect(p1.folded).toBe(false)
    expect(c1.invisible).toBe(false)

    // fold_inact_branches folds inactive p2 while keeping active p1 expanded
    onCmd?.('fold_inact_branches')
    expect(p1.folded).toBe(false)
    expect(p2.folded).toBe(true)
    expect(c2.invisible).toBe(true)

    // toggle_branch with selected pinned parent p2 expands it
    Selection.selectTab(p2.id)
    onCmd?.('toggle_branch')
    expect(p2.folded).toBe(false)
    expect(c2.invisible).toBe(false)
    Selection.resetSelection()

    // tabs_outdent on child c1 detaches it from pinned parent p1
    Selection.selectTab(c1.id)
    onCmd?.('tabs_outdent')
    expect(c1.parentId).toBe(-1)
    expect(p1.isParent).toBe(false)
    expect(panel.reactive.visibleTabIds).toStrictEqual([3, 4])

    Keybindings.resetListeners()
    Windows.resetWindowsListeners()
  })

  test('keyboard indent and outdent keep a tab in its section or in the panel', () => {
    let onCmd: ((name: string) => void) | undefined
    ;(browser.commands as any).onCommand = {
      addListener: (fn: (name: string) => void) => (onCmd = fn),
      removeListener: vi.fn(),
    }
    Keybindings.setupListeners()
    for (const name of ['tabs_indent', 'tabs_outdent']) {
      Keybindings.reactive.byName[name] = { name, shortcut: '', error: '', focus: false }
    }
    Settings.state.pinnedTabsList = true
    const panel = setupPanel('p1')
    addMTab({ id: 1, pinned: true })
    addMTab({ id: 2, pinned: true })
    const free = addMTab({ id: 3 })
    const sk1 = addMTab({ id: 4, parentId: 1 })
    const sk2 = addMTab({ id: 5, parentId: 1 })
    const next = addMTab({ id: 6 })
    const last = addMTab({ id: 7 })
    Sidebar.recalcTabsPanels()
    Tabs.updateTabsTree()
    Sidebar.recalcVisibleTabs()
    expect(panel.reactive.pinnedBranches).toStrictEqual({ 1: [4, 5] })
    const press = (name: string, id: ID) => {
      Selection.resetSelection()
      Selection.selectTab(id)
      onCmd?.(name)
    }

    // The first row of a section has nothing above it in the section
    press('tabs_indent', sk1.id)
    expect(sk1.parentId).toBe(1)

    press('tabs_indent', sk2.id)
    expect([sk2.parentId, sk2.lvl]).toStrictEqual([4, 1])
    expect(panel.reactive.pinnedBranches).toStrictEqual({ 1: [4, 5] })
    press('tabs_outdent', sk2.id)
    expect([sk2.parentId, sk2.lvl]).toStrictEqual([1, 0])

    // A panel tab never nests under a section row; the section rows between it and the
    // panel tab above it keep it where it is
    press('tabs_indent', next.id)
    expect(next.parentId).toBe(-1)
    expect(free.isParent).toBe(false)
    press('tabs_indent', last.id)
    expect([last.parentId, last.lvl]).toStrictEqual([6, 1])
    expect(panel.reactive.visibleTabIds).toStrictEqual([3, 6, 7])
    expect(panel.reactive.pinnedBranches).toStrictEqual({ 1: [4, 5] })

    // Out of the section: the panel draws it at once
    press('tabs_outdent', sk1.id)
    expect(sk1.parentId).toBe(-1)
    expect(panel.reactive.pinnedBranches).toStrictEqual({ 1: [5] })
    expect(panel.reactive.visibleTabIds).toStrictEqual([3, 4, 6, 7])

    Keybindings.resetListeners()
  })

  test('a shift-click range that starts or ends in a section follows the rows the bar shows', () => {
    Settings.state.pinnedTabsList = true
    setupPanel('p1')
    addMTab({ id: 1, pinned: true })
    addMTab({ id: 2, pinned: true })
    addMTab({ id: 8, pinned: true })
    addMTab({ id: 4, parentId: 1 })
    addMTab({ id: 5, parentId: 1 })
    addMTab({ id: 6, parentId: 2, folded: true })
    addMTab({ id: 7, parentId: 6 })
    addMTab({ id: 3 })
    addMTab({ id: 9 })
    Sidebar.recalcTabsPanels()
    Tabs.updateTabsTree()
    Sidebar.recalcVisibleTabs()
    const range = (from: ID, to: ID) => {
      Selection.resetSelection()
      Selection.selectTab(from)
      const target = Tabs.byId[to]
      if (target) Selection.selectTabsRange(target)
      return Selection.ids()
    }

    // Bar rows: 1, 4, 5, 2, 6 (folded, 7 hidden), 8; then the panel: 3, 9.
    // Pinned rows between stay out, as ctrl-click keeps them out; a folded branch goes along.
    expect(range(4, 6)).toStrictEqual([4, 5, 6, 7])
    expect(range(5, 8)).toStrictEqual([5, 6, 7])
    expect(range(6, 3)).toStrictEqual([6, 7, 3])
    expect(range(3, 5)).toStrictEqual([5, 6, 7, 3])
    // From a pinned tab (the active one, with shiftSelAct) into a section: never a pinned tab
    expect(range(1, 5)).toStrictEqual([4, 5])
    expect(range(2, 6)).toStrictEqual([6, 7])
    expect(range(8, 4)).toStrictEqual([4, 5, 6, 7])
    // The top bar draws every pinned tab, with the active panel's branches
    Settings.state.pinnedTabsPosition = 'top'
    Sidebar.recalcVisibleTabs()
    expect(range(5, 8)).toStrictEqual([5, 6, 7])
    expect(range(1, 5)).toStrictEqual([4, 5])
    // Without a section tab at either end nothing changes
    expect(range(1, 8)).toStrictEqual([1, 2, 8])
    expect(range(1, 3)).toStrictEqual([])
  })

  test('a first shift-click starts at the active tab when the range can follow the rows', () => {
    Settings.state.pinnedTabsList = true
    setupPanel('p1')
    addMTab({ id: 1, pinned: true })
    addMTab({ id: 2, pinned: true })
    addMTab({ id: 4, parentId: 1 })
    addMTab({ id: 3 })
    addMTab({ id: 9 })
    Sidebar.recalcTabsPanels()
    Tabs.updateTabsTree()
    Sidebar.recalcVisibleTabs()
    const tab = (id: ID) => Tabs.byId[id] as Tab
    // a section row and a panel tab, either way round
    expect(Selection.rangeFromActive(tab(4), tab(3))).toBe(true)
    expect(Selection.rangeFromActive(tab(3), tab(4))).toBe(true)
    // one list
    expect(Selection.rangeFromActive(tab(1), tab(4))).toBe(true)
    expect(Selection.rangeFromActive(tab(3), tab(9))).toBe(true)
    // a plain pinned tab and a panel tab: no range can hold both
    expect(Selection.rangeFromActive(tab(1), tab(3))).toBe(false)
    expect(Selection.rangeFromActive(tab(3), tab(2))).toBe(false)

    // the range itself, from the active section row
    Selection.resetSelection()
    Selection.selectTab(4)
    Selection.selectTabsRange(tab(9))
    expect(Selection.ids()).toStrictEqual([4, 3, 9])
  })

  test('tab lifecycle handlers attach new children, clear on remove, and auto-expand safely', async () => {
    const handlers: Record<string, (...args: any[]) => any> = {}
    const makeEv = (name: string) => ({
      addListener: (fn: (...args: any[]) => any) => (handlers[name] = fn),
      removeListener: vi.fn(),
    })
    ;(browser.tabs as any).onCreated = makeEv('onCreated')
    ;(browser.tabs as any).onUpdated = makeEv('onUpdated')
    ;(browser.tabs as any).onRemoved = makeEv('onRemoved')
    ;(browser.tabs as any).onMoved = makeEv('onMoved')
    ;(browser.tabs as any).onDetached = makeEv('onDetached')
    ;(browser.tabs as any).onAttached = makeEv('onAttached')
    ;(browser.tabs as any).onActivated = makeEv('onActivated')

    Windows.setCurrentId(10)
    const panel = setupPanel('p1')
    const p1 = addMTab({ id: 1, pinned: true, windowId: 10, url: 'https://example.com' })
    const p2 = addMTab({ id: 2, pinned: true, windowId: 10, url: 'https://example.org' })
    Sidebar.recalcTabsPanels()
    Tabs.updateTabsTree()
    Sidebar.recalcVisibleTabs()
    Tabs.setReady(true)
    Tabs.setupTabsListeners()

    // Opening a new tab from pinned tab p1 makes p1 its parent even with p2 between them
    await handlers.onCreated({
      id: 3,
      index: 2,
      windowId: 10,
      openerTabId: 1,
      pinned: false,
      active: false,
      hidden: false,
      highlighted: false,
      incognito: false,
      isInReaderMode: false,
      lastAccessed: Date.now(),
      cookieStoreId: 'firefox-default',
      title: 'Child',
      url: 'https://example.com/child',
    })

    const c1 = Tabs.byId[3]
    expect(c1).toBeDefined()
    expect(c1?.parentId).toBe(p1.id)
    expect(c1?.lvl).toBe(0)
    expect(p1.isParent).toBe(true)
    expect(panel.reactive.visibleTabIds).toStrictEqual([3])

    // Fold p1, then verify autoExpandTabs does not re-expand when switching from child to parent
    Settings.state.autoExpandTabs = true
    Tabs.foldTabsBranch(p1.id)
    expect(p1.folded).toBe(true)
    handlers.onActivated({ windowId: 10, tabId: p1.id, previousTabId: 3 })
    expect(p1.folded).toBe(true)

    // Activating invisible child expands its folded pinned parent
    handlers.onActivated({ windowId: 10, tabId: 3, previousTabId: p2.id })
    expect(p1.folded).toBe(false)
    expect(c1?.invisible).toBe(false)

    // Removing the last child clears isParent/folded on pinned parent p1
    Tabs.foldTabsBranch(p1.id)
    handlers.onRemoved(3, { windowId: 10, isWindowClosing: false })
    expect(p1.isParent).toBe(false)
    expect(p1.folded).toBe(false)
    expect(p1.reactive.branchLen).toBe(0)

    Tabs.resetTabsListeners()
  })

  test('closing the branches of two pinned parents at once leaves neither a parent', () => {
    const handlers: Record<string, (...args: any[]) => any> = {}
    const makeEv = (name: string) => ({
      addListener: (fn: (...args: any[]) => any) => (handlers[name] = fn),
      removeListener: vi.fn(),
    })
    for (const name of [
      'onCreated',
      'onUpdated',
      'onRemoved',
      'onMoved',
      'onDetached',
      'onAttached',
      'onActivated',
    ]) {
      ;(browser.tabs as any)[name] = makeEv(name)
    }
    Windows.setCurrentId(10)
    setupPanel('p1')
    const p1 = addMTab({ id: 1, pinned: true, windowId: 10 })
    const p2 = addMTab({ id: 2, pinned: true, windowId: 10 })
    addMTab({ id: 3, parentId: 2, windowId: 10 })
    addMTab({ id: 4, parentId: 1, windowId: 10 })
    const keep = addMTab({ id: 5, windowId: 10 })
    addMTab({ id: 6, parentId: 5, windowId: 10 })
    Sidebar.recalcTabsPanels()
    Tabs.updateTabsTree()
    Sidebar.recalcVisibleTabs()
    Tabs.setReady(true)
    Tabs.setupTabsListeners()
    expect([p1.isParent, p2.isParent, keep.isParent]).toStrictEqual([true, true, true])

    // One batch, as a middle click on a selection closes it
    Tabs.setRemovingTabs([3, 4, 6])
    for (const id of [3, 4, 6]) handlers.onRemoved(id, { windowId: 10, isWindowClosing: false })
    expect([p1.isParent, p2.isParent, keep.isParent]).toStrictEqual([false, false, false])
    expect([p1.reactive.isParent, p2.reactive.isParent]).toStrictEqual([false, false])

    Tabs.resetTabsListeners()
  })

  test('closing a folded pinned parent unhides children and unpinning reconciles the tree', () => {
    const handlers: Record<string, (...args: any[]) => any> = {}
    const makeEv = (name: string) => ({
      addListener: (fn: (...args: any[]) => any) => (handlers[name] = fn),
      removeListener: vi.fn(),
    })
    ;(browser.tabs as any).onCreated = makeEv('onCreated')
    ;(browser.tabs as any).onUpdated = makeEv('onUpdated')
    ;(browser.tabs as any).onRemoved = makeEv('onRemoved')
    ;(browser.tabs as any).onMoved = makeEv('onMoved')
    ;(browser.tabs as any).onDetached = makeEv('onDetached')
    ;(browser.tabs as any).onAttached = makeEv('onAttached')
    ;(browser.tabs as any).onActivated = makeEv('onActivated')
    ;(browser.tabs as any).move = vi.fn(() => Promise.resolve([]))

    Settings.state.rmChildTabs = 'none'
    Settings.updPrecalcSettings()
    Windows.setCurrentId(10)

    const panel = setupPanel('p1')
    const p1 = addMTab({ id: 1, pinned: true, windowId: 10 })
    const p2 = addMTab({ id: 2, pinned: true, windowId: 10 })
    const c2 = addMTab({ id: 3, parentId: 2, windowId: 10 })
    const n1 = addMTab({ id: 4, windowId: 10 })
    const c1 = addMTab({ id: 5, parentId: 1, windowId: 10 })

    Sidebar.recalcTabsPanels()
    Tabs.updateTabsTree()
    Sidebar.recalcVisibleTabs()
    Tabs.setReady(true)
    Tabs.setupTabsListeners()

    // Fold p1, then close p1: its child c1 is unhidden and promoted to root
    Tabs.foldTabsBranch(p1.id)
    expect(c1.invisible).toBe(true)
    handlers.onRemoved(p1.id, { windowId: 10, isWindowClosing: false })
    expect(c1.invisible).toBe(false)
    expect(c1.parentId).toBe(-1)
    expect(panel.reactive.visibleTabIds).toStrictEqual([3, 4, 5])

    // Unpin p2: contiguous child c2 stays attached under unpinned p2 at lvl 1
    Tabs.foldTabsBranch(p2.id)
    handlers.onUpdated(p2.id, { pinned: false }, { ...p2, pinned: false })
    expect(p2.pinned).toBe(false)
    expect(p2.isParent).toBe(true)
    expect(p2.folded).toBe(true)
    expect(c2.parentId).toBe(p2.id)
    expect(c2.lvl).toBe(1)
    expect(c2.invisible).toBe(true)
    expect(n1.parentId).toBe(-1)
    expect(panel.reactive.visibleTabIds).toStrictEqual([2, 4, 5])

    Tabs.resetTabsListeners()
  })

  test('pinning a parent that moves past unrelated tabs never adopts them', () => {
    const handlers: Record<string, (...args: any[]) => any> = {}
    const makeEv = (name: string) => ({
      addListener: (fn: (...args: any[]) => any) => (handlers[name] = fn),
      removeListener: vi.fn(),
    })
    ;(browser.tabs as any).onCreated = makeEv('onCreated')
    ;(browser.tabs as any).onUpdated = makeEv('onUpdated')
    ;(browser.tabs as any).onRemoved = makeEv('onRemoved')
    ;(browser.tabs as any).onMoved = makeEv('onMoved')
    ;(browser.tabs as any).onDetached = makeEv('onDetached')
    ;(browser.tabs as any).onAttached = makeEv('onAttached')
    ;(browser.tabs as any).onActivated = makeEv('onActivated')
    const tabsMoveMock = vi.fn(() => Promise.resolve([]))
    ;(browser.tabs as any).move = tabsMoveMock

    Windows.setCurrentId(10)
    const panel = setupPanel('p1')
    const a = addMTab({ id: 1, windowId: 10 })
    const b = addMTab({ id: 2, windowId: 10 })
    const p = addMTab({ id: 3, windowId: 10 })
    const c1 = addMTab({ id: 4, parentId: 3, windowId: 10 })
    const g1 = addMTab({ id: 5, parentId: 4, windowId: 10 })
    const c2 = addMTab({ id: 6, parentId: 3, windowId: 10 })

    Sidebar.recalcTabsPanels()
    Tabs.updateTabsTree()
    Sidebar.recalcVisibleTabs()
    Tabs.setReady(true)
    Tabs.setupTabsListeners()
    tabsUpdateMock.mockClear()

    // Firefox fires tabs.onMoved (to index 0) before tabs.onUpdated ({ pinned: true })
    handlers.onMoved(p.id, { windowId: 10, fromIndex: 2, toIndex: 0 })
    handlers.onUpdated(p.id, { pinned: true }, { ...p, pinned: true, index: 0 })

    expect(p.pinned).toBe(true)
    expect(p.isParent).toBe(true)
    expect(a.parentId).toBe(-1)
    expect(a.lvl).toBe(0)
    expect(b.parentId).toBe(-1)
    expect(b.lvl).toBe(0)
    expect(c1.parentId).toBe(p.id)
    expect(c1.lvl).toBe(0)
    expect(g1.parentId).toBe(c1.id)
    expect(g1.lvl).toBe(1)
    expect(c2.parentId).toBe(p.id)
    expect(c2.lvl).toBe(0)
    expect(Tabs.getBranch(p, false).map(t => t.id)).toStrictEqual([4, 5, 6])
    expect(tabsUpdateMock).not.toHaveBeenCalledWith(a.id, { openerTabId: p.id })
    expect(tabsUpdateMock).not.toHaveBeenCalledWith(b.id, { openerTabId: p.id })

    // Folding pinned parent hides only its real descendants, never A or B
    Tabs.foldTabsBranch(p.id)
    expect(p.folded).toBe(true)
    expect(p.reactive.branchLen).toBe(3)
    expect(a.invisible).toBe(false)
    expect(b.invisible).toBe(false)
    expect(c1.invisible).toBe(true)
    expect(g1.invisible).toBe(true)
    expect(c2.invisible).toBe(true)
    expect(panel.reactive.visibleTabIds).toStrictEqual([1, 2])

    // Expanding shows the branch again
    Tabs.expTabsBranch(p.id)
    expect(p.folded).toBe(false)
    expect(panel.reactive.visibleTabIds).toStrictEqual([1, 2, 4, 5, 6])

    // Unpinning places P right before its first child so the branch stays intact without adopting A or B
    handlers.onUpdated(p.id, { pinned: false }, { ...p, pinned: false })
    expect(p.pinned).toBe(false)
    expect(p.isParent).toBe(true)
    expect(Tabs.list.map(t => t.id)).toStrictEqual([1, 2, 3, 4, 5, 6])
    expect(a.parentId).toBe(-1)
    expect(b.parentId).toBe(-1)
    expect(c1.parentId).toBe(p.id)
    expect(c1.lvl).toBe(1)
    expect(g1.parentId).toBe(c1.id)
    expect(g1.lvl).toBe(2)
    expect(c2.parentId).toBe(p.id)
    expect(c2.lvl).toBe(1)
    expect(tabsMoveMock).toHaveBeenCalledWith(p.id, { index: 2 })

    Tabs.resetTabsListeners()
  })

  test('pinning a folded parent across unrelated tabs or panels preserves fold and real children', () => {
    const handlers: Record<string, (...args: any[]) => any> = {}
    const makeEv = (name: string) => ({
      addListener: (fn: (...args: any[]) => any) => (handlers[name] = fn),
      removeListener: vi.fn(),
    })
    ;(browser.tabs as any).onCreated = makeEv('onCreated')
    ;(browser.tabs as any).onUpdated = makeEv('onUpdated')
    ;(browser.tabs as any).onRemoved = makeEv('onRemoved')
    ;(browser.tabs as any).onMoved = makeEv('onMoved')
    ;(browser.tabs as any).onDetached = makeEv('onDetached')
    ;(browser.tabs as any).onAttached = makeEv('onAttached')
    ;(browser.tabs as any).onActivated = makeEv('onActivated')

    Settings.state.hideFoldedTabs = true
    Windows.setCurrentId(10)
    const p1 = setupPanel('p1')
    const p2 = addMPanel({ type: PanelType.tabs, id: 'p2' })
    if (!p2 || p2.type !== PanelType.tabs) throw new Error('expected tabs panel')

    const a = addMTab({ id: 1, panelId: p1.id, windowId: 10 })
    const b = addMTab({ id: 2, panelId: p1.id, windowId: 10 })
    const parent = addMTab({ id: 3, panelId: p2.id, windowId: 10 })
    const c1 = addMTab({ id: 4, panelId: p2.id, parentId: 3, windowId: 10 })
    const c2 = addMTab({ id: 5, panelId: p2.id, parentId: 3, windowId: 10 })

    Sidebar.recalcTabsPanels()
    Tabs.updateTabsTree()
    Sidebar.recalcVisibleTabs()
    Tabs.setReady(true)
    Tabs.setupTabsListeners()

    Tabs.foldTabsBranch(parent.id)
    expect(parent.folded).toBe(true)
    tabsHideMock.mockClear()

    // Pinning parent in p2 moves it to index 0 (over p1's tabs) before setting pinned=true
    handlers.onMoved(parent.id, { windowId: 10, fromIndex: 2, toIndex: 0 })
    handlers.onUpdated(parent.id, { pinned: true }, { ...parent, pinned: true, index: 0 })

    expect(parent.pinned).toBe(true)
    expect(parent.panelId).toBe(p2.id)
    expect(parent.isParent).toBe(true)
    expect(parent.folded).toBe(true)
    expect(parent.reactive.branchLen).toBe(2)
    expect(a.parentId).toBe(-1)
    expect(b.parentId).toBe(-1)
    expect(c1.parentId).toBe(parent.id)
    expect(c1.invisible).toBe(true)
    expect(c2.parentId).toBe(parent.id)
    expect(c2.invisible).toBe(true)
    expect(p1.reactive.visibleTabIds).toStrictEqual([1, 2])
    expect(p2.reactive.visibleTabIds).toStrictEqual([])
    expect(tabsHideMock).toHaveBeenCalledWith([4, 5])

    Tabs.resetTabsListeners()
  })

  test('pinning a nested parent after an existing pin keeps its real children without letting its former parent steal them back', () => {
    const handlers: Record<string, (...args: any[]) => any> = {}
    const makeEv = (name: string) => ({
      addListener: (fn: (...args: any[]) => any) => (handlers[name] = fn),
      removeListener: vi.fn(),
    })
    ;(browser.tabs as any).onCreated = makeEv('onCreated')
    ;(browser.tabs as any).onUpdated = makeEv('onUpdated')
    ;(browser.tabs as any).onRemoved = makeEv('onRemoved')
    ;(browser.tabs as any).onMoved = makeEv('onMoved')
    ;(browser.tabs as any).onDetached = makeEv('onDetached')
    ;(browser.tabs as any).onAttached = makeEv('onAttached')
    ;(browser.tabs as any).onActivated = makeEv('onActivated')

    Windows.setCurrentId(10)
    setupPanel('p1')
    const p0 = addMTab({ id: 1, pinned: true, windowId: 10 })
    const a = addMTab({ id: 2, windowId: 10 })
    const gp = addMTab({ id: 3, windowId: 10 })
    const p = addMTab({ id: 4, parentId: 3, windowId: 10 })
    const c1 = addMTab({ id: 5, parentId: 4, windowId: 10 })
    const s = addMTab({ id: 6, parentId: 3, windowId: 10 })

    Sidebar.recalcTabsPanels()
    Tabs.updateTabsTree()
    Sidebar.recalcVisibleTabs()
    Tabs.setReady(true)
    Tabs.setupTabsListeners()

    // Pinning P moves it to index 1 (right after existing pinned tab p0)
    handlers.onMoved(p.id, { windowId: 10, fromIndex: 3, toIndex: 1 })
    handlers.onUpdated(p.id, { pinned: true }, { ...p, pinned: true, index: 1 })

    expect(p0.isParent).toBe(false)
    expect(p.pinned).toBe(true)
    expect(p.isParent).toBe(true)
    expect(a.parentId).toBe(-1)
    expect(gp.parentId).toBe(-1)
    expect(c1.parentId).toBe(p.id)
    expect(c1.lvl).toBe(0)
    expect(s.parentId).toBe(-1)
    expect(s.lvl).toBe(0)
    expect(Tabs.getBranch(p, false).map(t => t.id)).toStrictEqual([5])

    Tabs.resetTabsListeners()
  })

  test('pinning a child of a pinned tab drops the parent from its saved data', () => {
    const handlers: Record<string, (...args: any[]) => any> = {}
    const makeEv = (name: string) => ({
      addListener: (fn: (...args: any[]) => any) => (handlers[name] = fn),
      removeListener: vi.fn(),
    })
    for (const name of [
      'onCreated',
      'onUpdated',
      'onRemoved',
      'onMoved',
      'onDetached',
      'onAttached',
      'onActivated',
    ]) {
      ;(browser.tabs as any)[name] = makeEv(name)
    }
    Windows.setCurrentId(10)
    setupPanel('p1')
    const pin = addMTab({ id: 1, pinned: true, windowId: 10 })
    const child = addMTab({ id: 2, parentId: 1, windowId: 10 })
    addMTab({ id: 3, windowId: 10 })
    Sidebar.recalcTabsPanels()
    Tabs.updateTabsTree()
    Sidebar.recalcVisibleTabs()
    Tabs.setReady(true)
    Tabs.setupTabsListeners()
    Tabs.saveTabData(child.id)
    expect(setTabValueMock).toHaveBeenLastCalledWith(
      2,
      'data',
      expect.objectContaining({ parentId: 1 })
    )

    // Already right after the pinned tabs: Firefox does not move it
    handlers.onUpdated(child.id, { pinned: true }, { ...child, pinned: true, index: 1 })

    expect(child.parentId).toBe(-1)
    expect(pin.isParent).toBe(false)
    expect(setTabValueMock).toHaveBeenLastCalledWith(
      2,
      'data',
      expect.objectContaining({ parentId: -1 })
    )

    Tabs.resetTabsListeners()
  })

  test('pin as section nests the tabs under a header that is not the last pinned tab', async () => {
    const tabsMoveMock = vi.fn(() => Promise.resolve([]))
    ;(browser.tabs as any).move = tabsMoveMock
    Settings.state.pinnedTabsList = true
    const panel = setupPanel('p1')
    addMTab({ id: 1, pinned: true })
    addMTab({ id: 2, pinned: true })
    addMTab({ id: 3 })
    addMTab({ id: 4 })
    addMTab({ id: 5 })
    Sidebar.recalcTabsPanels()
    Tabs.updateTabsTree()
    Sidebar.recalcVisibleTabs()

    await Tabs.pinAsSection([1, 4, 5])

    expect(Tabs.list.map(t => [t.id, t.parentId])).toStrictEqual([
      [1, -1],
      [2, -1],
      [4, 1],
      [5, 1],
      [3, -1],
    ])
    expect(tabsMoveMock).toHaveBeenCalledWith([4, 5], { windowId: Windows.id, index: 2 })
    expect(panel.reactive.pinnedBranches).toStrictEqual({ 1: [4, 5] })
    expect(panel.reactive.visibleTabIds).toStrictEqual([3])
  })

  test('a section head moved within the pinned tabs keeps its branch and its fold', async () => {
    const panel = setupPanel('p1')
    Windows.setCurrentId(10)
    ;(browser.tabs as any).move = vi.fn(() => Promise.resolve([]))
    addMTab({ id: 1, pinned: true })
    const head = addMTab({ id: 2, pinned: true })
    addMTab({ id: 3, pinned: true })
    addMTab({ id: 4, parentId: 2 })
    addMTab({ id: 5, parentId: 4 })
    addMTab({ id: 6, parentId: 2 })
    addMTab({ id: 7 })
    Sidebar.recalcTabsPanels()
    Tabs.updateTabsTree()
    head.reactive.folded = head.folded = true
    Tabs.updateTabsTree()
    Sidebar.recalcVisibleTabs()

    // the drop sends the head alone (withoutPinnedBranch)
    const src = { windowId: 10, panelId: 'p1', pinned: true }
    await Tabs.move([{ id: 2 }], src, { windowId: 10, panelId: 'p1', pinned: true, index: 3 })
    expect(Tabs.list.map(t => t.id)).toStrictEqual([1, 3, 2, 4, 5, 6, 7])
    expect([4, 5, 6].map(id => Tabs.byId[id]?.parentId)).toStrictEqual([2, 4, 2])
    expect(head.folded).toBe(true)
    expect(Tabs.getBranch(head, false).map(t => t.id)).toStrictEqual([4, 5, 6])
    expect(panel.reactive.visibleTabIds).toStrictEqual([7])
  })
})
