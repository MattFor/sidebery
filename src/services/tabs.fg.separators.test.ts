import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Tab } from 'src/types'
import { PanelType } from 'src/enums'
import * as D from 'src/defaults'
import * as Tabs from 'src/services/tabs.fg'
import * as Sidebar from 'src/services/sidebar.fg'
import * as Settings from 'src/services/settings'
import * as Windows from 'src/services/windows.fg'
import { setupExternalFolds } from 'src/services/folds.external.fg'
import { addMTab, resetMTabs, setDefaultMTabPanel } from 'src/defaults/mocks.tabs.fg'
import { addMPanel, resetMSidebar } from 'src/defaults/mocks.sidebar.fg'

type Listener = (msg: any, sender: { id?: string }) => Promise<unknown> | undefined

describe('Separators in the pinned list', () => {
  let listener: Listener | undefined

  beforeEach(() => {
    Settings.resetSettings()
    Settings.state.tabsTree = true
    Settings.state.pinnedTabsList = true
    Settings.state.pinnedTabsPosition = 'panel'
    ;(browser as any).sessions = { setTabValue: vi.fn(() => Promise.resolve()) }
    ;(browser.tabs as any).update = vi.fn(() => Promise.resolve({}))
    ;(browser.runtime as any).onMessageExternal = { addListener: (fn: Listener) => (listener = fn) }
    ;(browser.runtime as any).sendMessage = vi.fn(() => Promise.resolve())
    const panel = addMPanel({ type: PanelType.tabs, id: 'p1' })
    if (!panel || panel.type !== PanelType.tabs) throw new Error('expected tabs panel')
    Sidebar.reactive.nav = [...Sidebar.nav]
    setDefaultMTabPanel('p1')
    Sidebar.setActivePanelId('p1')
    Windows.setCurrentId(10)
  })

  afterEach(() => {
    Tabs.cancelCachingTabsData()
    Tabs.cancelSavingTabData()
    Tabs.setReady(false)
    Tabs.setPinned([])
    Tabs.reactive.pinnedIds = []
    resetMTabs()
    resetMSidebar()
    Windows.setCurrentId(D.NOID)
    Settings.resetSettings()
  })

  // Pinned 1 2 3 4 5, 3 heads a section of 6 and 7; panel 8
  function setup() {
    for (const id of [1, 2, 3, 4, 5]) addMTab({ id, pinned: true })
    addMTab({ id: 6, parentId: 3 })
    addMTab({ id: 7, parentId: 3 })
    addMTab({ id: 8 })
    Sidebar.recalcTabsPanels()
    Tabs.updateTabsTree()
    Sidebar.recalcVisibleTabs()
    Tabs.setReady(true)
    const panel = Sidebar.panelsById.p1
    if (!panel || panel.type !== PanelType.tabs) throw new Error('expected tabs panel')
    const rows = () =>
      Tabs.pinnedRows(panel.reactive.pinnedTabIds, panel.reactive.pinnedBranches).map(r =>
        r.kind === 'sep'
          ? `[${Tabs.byId[r.id]?.sep}${r.count !== undefined ? '+' + r.count : ''}]`
          : r.id
      )
    const tab = (id: ID) => Tabs.byId[id] as Tab
    return { rows, tab }
  }

  test('a separator groups the pinned tabs under it with their sections; folded it hides them', () => {
    const { rows, tab } = setup()
    Tabs.setSep(tab(2), 'Dev')
    Tabs.setSep(tab(5), 'Uni')
    expect(rows()).toStrictEqual([1, '[Dev]', 2, 3, 6, 7, 4, '[Uni]', 5])

    Tabs.foldSep(tab(2), true)
    // 2, 3 with its 2 tabs, 4
    expect(rows()).toStrictEqual([1, '[Dev+5]', '[Uni]', 5])
    expect(tab(2).reactive.sepFolded).toBe(true)

    // a tab of the folded group comes into view: the group opens
    Tabs.showSepGroupOf(tab(6))
    expect(rows()).toStrictEqual([1, '[Dev]', 2, 3, 6, 7, 4, '[Uni]', 5])

    // icon-only pinned tabs draw no separators
    Settings.state.pinnedTabsList = false
    expect(rows()).toStrictEqual([1, 2, 3, 6, 7, 4, 5])
  })

  test('the first tab leaving its group hands the separator to the next one', () => {
    const { tab } = setup()
    Tabs.setSep(tab(2), 'Dev')
    Tabs.setSep(tab(4), 'Uni')

    Tabs.handOverSep(tab(2), new Set([2]), true)
    expect([tab(2).sep, tab(3).sep]).toStrictEqual([undefined, 'Dev'])

    // a group's last tab moving within the list keeps its separator; leaving the list drops it
    Tabs.handOverSep(tab(4), new Set([4, 5]))
    expect(tab(4).sep).toBe('Uni')
    Tabs.handOverSep(tab(4), new Set([4, 5]), true)
    expect(tab(4).sep).toBeUndefined()
    expect(tab(5).sep).toBeUndefined()
  })

  test('an unpin by the browser, which first moves the tab to the end of the pinned tabs, hands over', () => {
    const { tab } = setup()
    Tabs.setSep(tab(1), 'Dev')
    Tabs.noteSepMove(tab(1))
    Tabs.list.splice(4, 0, ...Tabs.list.splice(0, 1))
    Tabs.updateTabsIndexes()
    Tabs.handOverSep(tab(1), undefined, true)
    expect([tab(1).sep, tab(2).sep]).toStrictEqual([undefined, 'Dev'])
  })

  test('a closed tab that comes back takes its separator back, past tabs closed with it', () => {
    const { tab } = setup()
    Tabs.setSep(tab(2), 'Dev', true)
    // 2 then 3 close: Dev goes to 3, then to 4
    Tabs.handOverSep(tab(2), undefined, true)
    Tabs.handOverSep(tab(3), undefined, true)
    expect(tab(4).sep).toBe('Dev')
    expect(tab(4).sepFolded).toBe(true)

    const back = addMTab({ id: 9, pinned: true })
    Tabs.reclaimSep(back, 2, 'Dev', true)
    expect([back.sep, back.sepFolded, tab(4).sep]).toStrictEqual(['Dev', true, undefined])
  })

  test('the door reads separators and sets them; a missing field leaves them', async () => {
    const { tab } = setup()
    setupExternalFolds()
    const door = listener as Listener
    Tabs.setSep(tab(2), 'Dev')

    const tree = (await door({ type: 'sidebery-tree', windowId: 10 }, {})) as any[]
    expect(tree.find(t => t.id === 2)).toMatchObject({ sep: 'Dev', sepFolded: false })
    expect(tree.find(t => t.id === 3)).toMatchObject({ sep: null, sepFolded: false })

    await expect(door({ type: 'sidebery-set', tabId: 2, color: 'red' }, {})).resolves.toBe(true)
    expect(tab(2).sep).toBe('Dev')
    await expect(door({ type: 'sidebery-set', tabId: 2, sepFolded: true }, {})).resolves.toBe(true)
    expect([tab(2).sep, tab(2).sepFolded]).toStrictEqual(['Dev', true])
    await expect(door({ type: 'sidebery-set', tabId: 4, sep: '' }, {})).resolves.toBe(true)
    expect(tab(4).sep).toBe('')
    await expect(door({ type: 'sidebery-set', tabId: 2, sep: null }, {})).resolves.toBe(true)
    expect([tab(2).sep, tab(2).sepFolded]).toStrictEqual([undefined, false])

    const long = 'x'.repeat(Tabs.SEP_NAME_MAX + 1)
    await expect(door({ type: 'sidebery-set', tabId: 3, sep: long }, {})).resolves.toBe(false)
    await expect(door({ type: 'sidebery-set', tabId: 3, sepFolded: 'yes' }, {})).resolves.toBe(
      false
    )
    expect(tab(3).sep).toBeUndefined()
  })
})
