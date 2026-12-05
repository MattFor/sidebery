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

    // a container's end mark
    await expect(door({ type: 'sidebery-set', tabId: 3, sepEnd: true }, {})).resolves.toBe(true)
    expect(!!tab(3).sepEnd).toBe(true)
    const tree2 = (await door({ type: 'sidebery-tree', windowId: 10 }, {})) as any[]
    expect(tree2.find(t => t.id === 3)).toMatchObject({ sepEnd: true })
    expect(tree2.find(t => t.id === 1)).toMatchObject({ sepEnd: false })
    await expect(door({ type: 'sidebery-set', tabId: 3, sepEnd: 1 }, {})).resolves.toBe(false)
    await expect(door({ type: 'sidebery-set', tabId: 3, sepEnd: false }, {})).resolves.toBe(true)
    expect(!!tab(3).sepEnd).toBeFalsy()
  })

  describe('containers', () => {
    // Rows with the container segments each one is drawn in
    function framed(rows: Tabs.SepRow[]) {
      return rows.map(r => {
        const name =
          r.kind === 'sep'
            ? `${r.box ? '{' : '['}${Tabs.byId[r.id]?.sep}${r.count !== undefined ? '+' + r.count : ''}${r.box ? '}' : ']'}`
            : String(r.id)
        return r.boxes?.length ? `${name}:${r.boxes.map(b => b.pos + b.x).join(',')}` : name
      })
    }
    function bar() {
      const panel = Sidebar.panelsById.p1
      if (!panel || panel.type !== PanelType.tabs) throw new Error('expected tabs panel')
      return framed(Tabs.pinnedRows(panel.reactive.pinnedTabIds, panel.reactive.pinnedBranches))
    }

    test('a container holds only the tabs from its separator to its end mark', () => {
      const { tab } = setup()
      Tabs.setSep(tab(2), 'Box')
      Tabs.setSepEnd(tab(3), true)
      // 4 and 5 are below the end: outside; 3's section is drawn in the box
      expect(bar()).toStrictEqual(
        [1, '{Box}:top0', '2:mid0', '3:mid0', '6:mid-1', '7:end-1', 4, 5].map(String)
      )

      // folded, it hides 2 and 3 with its 2 tabs, and only those
      Tabs.foldSep(tab(2), true)
      expect(bar()).toStrictEqual(['1', '{Box+4}:solo0', '4', '5'])
    })

    test('a separator without an end mark stays a plain one and holds a container below it', () => {
      const { tab } = setup()
      Tabs.setSep(tab(1), 'Dev')
      Tabs.setSep(tab(2), 'Box')
      Tabs.setSepEnd(tab(2), true)
      // Dev runs on past the one-tab container to the end of the list
      expect(bar()).toStrictEqual(['[Dev]', '1', '{Box}:top0', '2:end0', '3', '6', '7', '4', '5'])
      Tabs.foldSep(tab(1), true)
      expect(bar()).toStrictEqual(['[Dev+7]'])
      Tabs.foldSep(tab(1), false)
      Tabs.foldSep(tab(2), true)
      expect(bar()).toStrictEqual(['[Dev]', '1', '{Box+1}:solo0', '3', '6', '7', '4', '5'])
    })

    test('a container inside a section holds the section rows it was given', () => {
      const { tab } = setup()
      addMTab({ id: 9, parentId: 3 })
      Sidebar.recalcTabsPanels()
      Tabs.updateTabsTree()
      Sidebar.recalcVisibleTabs()
      // 3 > 6 7 9: the box holds 7 only
      Tabs.setSep(tab(7), 'In')
      Tabs.setSepEnd(tab(7), true)
      expect(bar()).toStrictEqual(['1', '2', '3', '6', '{In}:top1', '7:end0', '9', '4', '5'])
      Tabs.foldSep(tab(7), true)
      expect(bar()).toStrictEqual(['1', '2', '3', '6', '{In+1}:solo1', '9', '4', '5'])
      // a tab activated in it opens it
      Tabs.showSepGroupOf(tab(7))
      expect(tab(7).sepFolded).toBe(false)
    })

    test('the panel list draws separators and containers; folded tabs are not visible', () => {
      const { tab } = setup()
      for (const id of [10, 11]) addMTab({ id })
      addMTab({ id: 13, parentId: 11 })
      addMTab({ id: 12 })
      Sidebar.recalcTabsPanels()
      Tabs.updateTabsTree()
      Sidebar.recalcVisibleTabs()
      const panel = Sidebar.panelsById.p1
      if (!panel || panel.type !== PanelType.tabs) throw new Error('expected tabs panel')
      expect(panel.reactive.sepRows).toBeNull()

      // panel: 8 10 11 > 13, 12; the box holds 10 and 11 with its child
      Tabs.setSep(tab(10), 'Read')
      Tabs.setSepEnd(tab(11), true)
      expect(framed(panel.reactive.sepRows ?? [])).toStrictEqual([
        '8',
        '{Read}:top0',
        '10:mid0',
        '11:mid0',
        '13:end0',
        '12',
      ])
      Tabs.foldSep(tab(10), true)
      expect(framed(panel.reactive.sepRows ?? [])).toStrictEqual(['8', '{Read+3}:solo0', '12'])
      expect(panel.reactive.visibleTabIds).toStrictEqual([8, 12])

      Tabs.removeSep(tab(10))
      expect([tab(10).sep, !!tab(11).sepEnd]).toStrictEqual([undefined, false])
      expect(panel.reactive.sepRows).toBeNull()
      expect(panel.reactive.visibleTabIds).toStrictEqual([8, 10, 11, 13, 12])
    })

    test('a tab leaving a container hands its marks on, within the container only', () => {
      const { tab } = setup()
      // Box: 2 3 4; 5 is outside
      Tabs.setSep(tab(2), 'Box')
      Tabs.setSepEnd(tab(4), true)

      // the end tab closes: the tab before it ends the box
      Tabs.handOverSep(tab(4), undefined, true)
      expect([!!tab(3).sepEnd, !!tab(4).sepEnd]).toStrictEqual([true, false])

      // the head closes: the next tab heads the box, never one past its end
      Tabs.handOverSep(tab(2), undefined, true)
      expect([tab(3).sep, !!tab(3).sepEnd, tab(4).sep]).toStrictEqual(['Box', true, undefined])

      // its only tab moves among the same siblings: it takes the box along; leaving them, it goes
      Tabs.handOverSep(tab(3), new Set([3]))
      expect([tab(3).sep, !!tab(3).sepEnd]).toStrictEqual(['Box', true])
      Tabs.handOverSep(tab(3), new Set([3]), true)
      expect([tab(3).sep, !!tab(3).sepEnd]).toStrictEqual([undefined, false])
    })

    test('a whole container moved together keeps both marks', () => {
      const { tab } = setup()
      Tabs.setSep(tab(2), 'Box')
      Tabs.setSepEnd(tab(3), true)
      const all = new Set([2, 3])
      Tabs.handOverSep(tab(2), all)
      Tabs.handOverSep(tab(3), all)
      expect([tab(2).sep, !!tab(3).sepEnd]).toStrictEqual(['Box', true])

      // only the head and the end move away: the tab between them is the box now
      Tabs.setSepEnd(tab(3), false)
      Tabs.setSepEnd(tab(4), true)
      const ends = new Set([2, 4])
      Tabs.handOverSep(tab(2), ends)
      Tabs.handOverSep(tab(4), ends)
      expect([tab(3).sep, !!tab(3).sepEnd, tab(2).sep, !!tab(4).sepEnd]).toStrictEqual([
        'Box',
        true,
        undefined,
        false,
      ])
    })

    test('a closed end tab that comes back takes its end mark back', () => {
      const { tab } = setup()
      Tabs.setSep(tab(2), 'Box')
      Tabs.setSepEnd(tab(4), true)
      Tabs.handOverSep(tab(4), undefined, true)
      expect(!!tab(3).sepEnd).toBe(true)
      const back = addMTab({ id: 9, pinned: true })
      Tabs.list.splice(3, 0, ...Tabs.list.splice(back.index, 1))
      Tabs.updateTabsIndexes()
      Tabs.reclaimSep(back, 4, undefined, false, true)
      expect([!!back.sepEnd, !!tab(3).sepEnd]).toStrictEqual([true, false])
    })

    test('a drop right under a container end, at its level, lands in the container', () => {
      const { tab } = setup()
      for (const id of [10, 11]) addMTab({ id })
      addMTab({ id: 12, parentId: 11 })
      Sidebar.recalcTabsPanels()
      Tabs.updateTabsTree()
      Tabs.setSep(tab(8), 'Read')
      Tabs.setSepEnd(tab(11), true)
      // under 11's child, at 11's level
      expect(Tabs.boxEndBefore(D.NOID, 12)).toBe(11)
      // inside 11's branch it is not the container's end
      expect(Tabs.boxEndBefore(11, 12)).toBe(D.NOID)
      expect(Tabs.boxEndBefore(D.NOID, 10)).toBe(D.NOID)
    })

    test('selected tabs next to each other become a container where they are', async () => {
      const { tab } = setup()
      await Tabs.boxSelected([3, 4, 6])
      // 6 is in 3's section: it goes along with 3
      expect([tab(3).sep, !!tab(4).sepEnd, !!tab(6).sepEnd]).toStrictEqual(['', true, false])
      expect(Tabs.sepEdit.id).toBe(3)
      expect(bar()).toStrictEqual([
        '1',
        '2',
        '{}:top0',
        '3:mid0',
        '6:mid-1',
        '7:mid-1',
        '4:end0',
        '5',
      ])
    })

    test('selected tabs apart move together under the first one, then become a container', async () => {
      const { tab } = setup()
      ;(browser.tabs as any).move = vi.fn(() => Promise.resolve([]))
      ;(browser.tabs as any).moveInSuccession = vi.fn(() => Promise.resolve())
      await Tabs.boxSelected([1, 4])
      expect(Tabs.list.filter(t => t.pinned).map(t => t.id)).toStrictEqual([1, 4, 2, 3, 5])
      expect(bar()).toStrictEqual(['{}:top0', '1:mid0', '4:end0', '2', '3', '6', '7', '5'])
    })

    test('a selection with a container head in it moves the old box marks out of the way', async () => {
      const { tab } = setup()
      Tabs.setSep(tab(1), 'Old')
      Tabs.setSepEnd(tab(2), true)
      // 1 and 2 were the old box; 1 is selected with 2: the old box goes
      await Tabs.boxSelected([1, 2])
      expect([tab(1).sep, !!tab(2).sepEnd]).toStrictEqual(['', true])
      expect(bar().filter(r => r.startsWith('{')).length).toBe(1)
    })
  })
})
