import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { PanelType } from 'src/enums'
import * as D from 'src/defaults'
import * as Tabs from 'src/services/tabs.fg'
import * as Sidebar from 'src/services/sidebar.fg'
import * as Settings from 'src/services/settings'
import * as Windows from 'src/services/windows.fg'
import { setupExternalFolds } from 'src/services/folds.external.fg'
import { addMTab, resetMTabs, setDefaultMTabPanel } from 'src/defaults/mocks.tabs.fg'
import * as Utils from 'src/utils'
import { addMPanel, resetMSidebar } from 'src/defaults/mocks.sidebar.fg'

type Listener = (msg: any, sender: { id?: string }) => Promise<unknown> | undefined

describe('The door for other extensions', () => {
  let listener: Listener | undefined
  let moved: number[][]
  let notices: [string, unknown][]

  beforeEach(() => {
    Settings.resetSettings()
    Settings.state.tabsTree = true
    Settings.state.pinnedTabsPosition = 'panel'
    moved = []
    notices = []
    ;(browser as any).sessions = {
      setTabValue: vi.fn(() => Promise.resolve()),
      setWindowValue: vi.fn(() => Promise.resolve()),
    }
    ;(browser.tabs as any).update = vi.fn(() => Promise.resolve({}))
    ;(browser.tabs as any).move = vi.fn((ids: number[]) => (moved.push(ids), Promise.resolve([])))
    ;(browser.tabs as any).moveInSuccession = vi.fn(() => Promise.resolve())
    ;(browser.tabs as any).query = vi.fn(() =>
      Promise.resolve(Tabs.list.map((t, index) => ({ id: t.id, index, pinned: t.pinned })))
    )
    ;(browser.runtime as any).onMessageExternal = { addListener: (fn: Listener) => (listener = fn) }
    ;(browser.runtime as any).sendMessage = vi.fn((id: string, msg: unknown) => {
      notices.push([id, msg])
      return Promise.resolve()
    })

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

  function setup() {
    const tabs = [
      addMTab({ id: 1, pinned: true }),
      addMTab({ id: 2 }),
      addMTab({ id: 3 }),
      addMTab({ id: 4 }),
      addMTab({ id: 5 }),
    ]
    Sidebar.recalcTabsPanels()
    Tabs.updateTabsTree()
    Sidebar.recalcVisibleTabs()
    Tabs.setReady(true)
    setupExternalFolds()
    if (!listener) throw new Error('no listener')
    return { door: listener, tabs }
  }

  test('arrange lays tabs out in place under pinned and normal parents', async () => {
    const { door } = setup()
    // 5 is not listed: it rides after 4, the listed tab it follows now
    const tabs = [
      { id: 1, parentId: -1 },
      { id: 4, parentId: 1 },
      { id: 3, parentId: -1 },
      { id: 2, parentId: 3 },
    ]
    await expect(door({ type: 'sidebery-arrange', windowId: 10, tabs }, {})).resolves.toBe(true)
    expect(Tabs.list.map(t => [t.id, t.parentId, t.lvl])).toStrictEqual([
      [1, -1, 0],
      [4, 1, 0],
      [5, -1, 0],
      [3, -1, 0],
      [2, 3, 1],
    ])
    expect(moved).toStrictEqual([[1, 4, 5, 3, 2]])

    // the same layout again changes nothing and moves nothing
    await expect(door({ type: 'sidebery-arrange', windowId: 10, tabs }, {})).resolves.toBe(true)
    expect(moved.length).toBe(1)
  })

  test('arrange refuses what is not a layout of this window', async () => {
    const { door } = setup()
    const arrange = (tabs: unknown) => door({ type: 'sidebery-arrange', windowId: 10, tabs }, {})
    await expect(
      arrange([
        { id: 2, parentId: -1 },
        { id: 2, parentId: -1 },
      ])
    ).resolves.toBe(false)
    await expect(arrange([{ id: '2', parentId: -1 }])).resolves.toBe(false)
    await expect(arrange('x')).resolves.toBe(false)
    expect(door({ type: 'sidebery-arrange', windowId: 11, tabs: [] }, {})).toBeUndefined()
    expect(Tabs.list.map(t => t.id)).toStrictEqual([1, 2, 3, 4, 5])
  })

  test('arrange waits until the sidebar has handled what the browser did', async () => {
    const { door } = setup()
    // the browser pinned tab 5 and moved it up; the sidebar has not heard yet
    const native = [1, 5, 2, 3, 4].map((id, index) => ({ id, index, pinned: id === 1 || id === 5 }))
    ;(browser.tabs as any).query = vi.fn(() => Promise.resolve(native))
    const done = door(
      { type: 'sidebery-arrange', windowId: 10, tabs: [{ id: 2, parentId: 1 }] },
      {}
    )
    await Utils.sleep(120)
    expect(Tabs.byId[2]?.parentId).toBe(-1)
    const five = Tabs.byId[5] as any
    five.pinned = true
    Tabs.list.splice(4, 1)
    Tabs.list.splice(1, 0, five)
    Tabs.updateTabsIndexes()
    await expect(done).resolves.toBe(true)
    expect(Tabs.list.map(t => [t.id, t.parentId])).toStrictEqual([
      [1, -1],
      [5, -1],
      [2, 1],
      [3, -1],
      [4, -1],
    ])
  })

  test('arrange refuses while the sidebar stays out of step with the browser', async () => {
    const { door } = setup()
    const native = [1, 4, 2, 3, 5].map((id, index) => ({ id, index, pinned: id === 1 }))
    ;(browser.tabs as any).query = vi.fn(() => Promise.resolve(native))
    const tabs = [{ id: 3, parentId: 2 }]
    await expect(door({ type: 'sidebery-arrange', windowId: 10, tabs }, {})).resolves.toBe(false)
    expect(Tabs.list.map(t => [t.id, t.parentId])).toStrictEqual([
      [1, -1],
      [2, -1],
      [3, -1],
      [4, -1],
      [5, -1],
    ])
    expect(moved).toStrictEqual([])
  })

  test('tree, set and the change notice', async () => {
    const { door } = setup()
    await expect(
      door({ type: 'sidebery-set', tabId: 3, color: 'red', title: 'Docs' }, {})
    ).resolves.toBe(true)
    await expect(door({ type: 'sidebery-set', tabId: 3, color: 'a b' }, {})).resolves.toBe(false)
    const tree = (await door({ type: 'sidebery-tree', windowId: 10 }, { id: 'other@ext' })) as any[]
    expect(tree.find(n => n.id === 3)).toStrictEqual({
      id: 3,
      parentId: -1,
      folded: false,
      color: 'red',
      title: 'Docs',
      seps: [],
      sepEnds: 0,
      sep: null,
      sepFolded: false,
      sepEnd: false,
    })

    vi.useFakeTimers()
    await door({ type: 'sidebery-set', tabId: 3, color: null }, {})
    await vi.advanceTimersByTimeAsync(100)
    vi.useRealTimers()
    expect(Tabs.byId[3]?.customColor).toBeUndefined()
    expect(notices).toStrictEqual([['other@ext', { type: 'sidebery-changed', windowId: 10 }]])
  })
})
