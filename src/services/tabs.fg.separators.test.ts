import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { SepHead, SepMarks, Tab, TabsPanel } from 'src/types'
import { PanelType } from 'src/enums'
import * as D from 'src/defaults'
import * as Tabs from 'src/services/tabs.fg'
import * as Sidebar from 'src/services/sidebar.fg'
import * as Settings from 'src/services/settings'
import * as Selection from 'src/services/selection.fg'
import * as Windows from 'src/services/windows.fg'
import * as Popups from 'src/services/popups.fg'
import { tabsMenuOptions } from 'src/services/menu.fg.options.tabs'
import { setupExternalFolds } from 'src/services/folds.external.fg'
import { addMTab, resetMTabs, setDefaultMTabPanel } from 'src/defaults/mocks.tabs.fg'
import { addMPanel, resetMSidebar } from 'src/defaults/mocks.sidebar.fg'

type Listener = (msg: any, sender: { id?: string }) => Promise<unknown> | undefined

describe('Separators and containers', () => {
  let listener: Listener | undefined

  beforeEach(() => {
    Tabs.forgetClosedSeps()
    Settings.resetSettings()
    Settings.state.tabsTree = true
    Settings.state.pinnedTabsList = true
    Settings.state.pinnedTabsPosition = 'panel'
    ;(browser as any).sessions = { setTabValue: vi.fn(() => Promise.resolve()) }
    ;(browser.tabs as any).update = vi.fn(() => Promise.resolve({}))
    ;(browser.tabs as any).move = vi.fn(() => Promise.resolve([]))
    ;(browser.tabs as any).moveInSuccession = vi.fn(() => Promise.resolve())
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
    Selection.resetSelection()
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

  function recalc() {
    Sidebar.recalcTabsPanels()
    Tabs.updateTabsTree()
    Sidebar.recalcVisibleTabs()
  }
  const tab = (id: ID) => Tabs.byId[id] as Tab
  const names = (id: ID) => (tab(id).seps ?? []).map(h => h.name)
  const ends = (id: ID) => tab(id).sepEnd ?? 0
  // A plain separator above a tab
  function sep(id: ID, name: string, folded?: boolean) {
    const head: SepHead = { name, box: false }
    if (folded) head.folded = true
    Tabs.setSeps(tab(id), [...(tab(id).seps ?? []), head])
  }
  // A container from one tab to another; made after the one around it
  function box(first: ID, last: ID, name: string) {
    Tabs.setSeps(tab(first), [...(tab(first).seps ?? []), { name, box: true }])
    Tabs.setSepEnd(tab(last), ends(last) + 1)
  }
  // Every mark: `<` a separator, `{` a container head, `}` a container end
  const marks = () =>
    Tabs.list
      .filter(t => t.seps || t.sepEnd)
      .map(t => {
        const heads = (t.seps ?? []).map(h => (h.box ? '{' : '<') + h.name).join('')
        return `${t.id}${heads}${'}'.repeat(t.sepEnd ?? 0)}`
      })
  // Rows as drawn, with the container segments each one is in
  function framed(rows: Tabs.SepRow[]) {
    return rows.map(r => {
      let name = String(r.id)
      if (r.kind === 'sep') {
        const count = r.count !== undefined ? '+' + r.count : ''
        name = r.box ? `{${r.name}${count}}` : `[${r.name}${count}]`
      }
      return r.boxes?.length ? `${name}:${r.boxes.map(b => b.pos + b.x).join(',')}` : name
    })
  }
  function tabsPanel() {
    const panel = Sidebar.panelsById.p1
    if (!panel || panel.type !== PanelType.tabs) throw new Error('expected tabs panel')
    return panel
  }
  function bar() {
    const panel = tabsPanel()
    return framed(Tabs.pinnedRows(panel.reactive.pinnedTabIds, panel.reactive.pinnedBranches))
  }
  const list = () => framed(tabsPanel().reactive.sepRows ?? [])

  // Pinned 1 2 3 4 5, 3 heads a section of 6 and 7; panel 8 and `more`
  function setup(more: Partial<Tab>[] = []) {
    for (const id of [1, 2, 3, 4, 5]) addMTab({ id, pinned: true })
    addMTab({ id: 6, parentId: 3 })
    addMTab({ id: 7, parentId: 3 })
    addMTab({ id: 8 })
    for (const t of more) addMTab(t)
    recalc()
    Tabs.setReady(true)
  }

  // As the handlers do when a tab closes: the record, the hand-over, then the tab goes
  function close(id: ID): SepMarks {
    const t = tab(id)
    const record: SepMarks = {}
    Tabs.copyMarks(t, record)
    Tabs.handOverSep(t, { leavesScope: true, closing: true })
    Tabs.list.splice(t.index, 1)
    delete Tabs.byId[id]
    Tabs.updateTabsIndexes()
    return record
  }
  // A closed tab comes back under a new id
  function reopen(oldId: ID, id: ID, index: number, record: SepMarks, props: Partial<Tab> = {}) {
    const back = addMTab({ id, pinned: true, ...props })
    Tabs.list.splice(index, 0, ...Tabs.list.splice(back.index, 1))
    Tabs.updateTabsIndexes()
    Tabs.reclaimSep(back, oldId, record)
    return back
  }

  describe('separators', () => {
    test('a separator groups the pinned tabs under it with their sections; folded it hides them', () => {
      setup()
      sep(2, 'Dev')
      sep(5, 'Uni')
      expect(bar()).toStrictEqual(['1', '[Dev]', '2', '3', '6', '7', '4', '[Uni]', '5'])

      Tabs.foldSep(tab(2), 0, true)
      // 2, 3 with its 2 tabs, 4
      expect(bar()).toStrictEqual(['1', '[Dev+5]', '[Uni]', '5'])
      expect(tab(2).reactive.seps[0].folded).toBe(true)

      // a tab of the folded group comes into view: the group opens
      Tabs.showSepGroupOf(tab(6))
      expect(bar()).toStrictEqual(['1', '[Dev]', '2', '3', '6', '7', '4', '[Uni]', '5'])

      // icon-only pinned tabs draw no separators
      Settings.state.pinnedTabsList = false
      expect(bar()).toStrictEqual(['1', '2', '3', '6', '7', '4', '5'])
    })

    test('a separator row keeps its key while its head is renamed, folded or handed on', () => {
      setup()
      sep(2, 'Dev')
      const key = () => {
        const panel = tabsPanel()
        const rows = Tabs.pinnedRows(panel.reactive.pinnedTabIds, panel.reactive.pinnedBranches)
        return rows.find(r => r.kind === 'sep')?.key
      }
      const was = key()
      expect(was).toMatch(/^s\d+$/)
      Tabs.renameSep(tab(2), 0, 'Work')
      Tabs.foldSep(tab(2), 0, true)
      expect(key()).toBe(was)
      Tabs.handOverSep(tab(2), { leavesScope: true })
      expect(marks()).toStrictEqual(['3<Work'])
      expect(key()).toBe(was)
    })

    test('the first tab leaving its group hands the separator to the next one', () => {
      setup()
      sep(2, 'Dev')
      sep(4, 'Uni')

      Tabs.handOverSep(tab(2), { leavesScope: true })
      expect(marks()).toStrictEqual(['3<Dev', '4<Uni'])

      // a group's last tab moving within the list keeps its separator; leaving the list drops it
      Tabs.handOverSep(tab(4), { leaving: new Set([4, 5]) })
      expect(names(4)).toStrictEqual(['Uni'])
      Tabs.handOverSep(tab(4), { leaving: new Set([4, 5]), leavesScope: true })
      expect(marks()).toStrictEqual(['3<Dev'])
    })

    test('a tab the browser moves away hands over before it goes', () => {
      setup()
      sep(1, 'Dev')
      // an unpin by the browser first moves the tab to the end of the pinned tabs
      Tabs.handOverSeps([tab(1)])
      Tabs.list.splice(4, 0, ...Tabs.list.splice(0, 1))
      Tabs.updateTabsIndexes()
      Tabs.handOverSep(tab(1), { leavesScope: true })
      expect(marks()).toStrictEqual(['2<Dev'])
    })

    test('one plain separator above a tab is enough; a container head takes one more', () => {
      setup()
      expect(Tabs.canAddSep(tab(2))).toBe(true)
      Tabs.addSep(tab(2))
      expect(Tabs.sepEditing()).toStrictEqual([2, 0])
      expect(Tabs.canAddSep(tab(2))).toBe(false)
      Tabs.addSep(tab(2))
      expect(marks()).toStrictEqual(['2<'])

      box(4, 5, 'Box')
      expect(Tabs.canAddSep(tab(4))).toBe(true)
    })

    test('a separator added to a tab in a container stays inside it', () => {
      setup()
      // marks of 5.7.0.913 say nothing of the kind
      Tabs.setSeps(tab(1), [{ name: 'Box' }])
      Tabs.setSepEnd(tab(3), 1)
      expect(bar()[0]).toBe('{Box}:top0')

      Tabs.addSep(tab(2))
      expect(tab(1).seps?.[0].box).toBe(true)
      expect(marks()).toStrictEqual(['1{Box', '2<', '3}'])
      expect(bar()).toStrictEqual([
        '{Box}:top0',
        '1:mid0',
        '[]:mid0',
        '2:mid0',
        '3:mid0',
        '6:mid-1',
        '7:end-1',
        '4',
        '5',
      ])
      // folded, it hides the rest of the container and nothing after it
      Tabs.foldSep(tab(2), 0, true)
      expect(bar()).toStrictEqual(['{Box}:top0', '1:mid0', '[+4]:end0', '4', '5'])
    })

    test('no separator is added right above or below another one of the same tab', () => {
      setup()
      sep(2, 'S')
      // above the row of S, and above tab 2: each would leave a separator without tabs
      expect(Tabs.canAddSep(tab(2), 0)).toBe(false)
      Tabs.addSep(tab(2), 0)
      Tabs.addSep(tab(2))
      expect(marks()).toStrictEqual(['2<S'])
      // a container under S: nothing goes between the two rows, a separator goes inside
      box(2, 3, 'Box')
      expect(Tabs.canAddSep(tab(2), 1)).toBe(false)
      Tabs.addSep(tab(2), 1)
      expect(marks()).toStrictEqual(['2<S{Box', '3}'])
      Tabs.addSep(tab(2))
      expect(marks()).toStrictEqual(['2<S{Box<', '3}'])
    })

    test('removing a separator leaves an older head the kind it showed as', () => {
      setup()
      // a head of 5.7.0.913 with no end before the next head: a separator
      Tabs.setSeps(tab(1), [{ name: 'Old' }])
      sep(2, 'S')
      Tabs.setSepEnd(tab(4), 1)
      Tabs.removeSep(tab(2), 0)
      expect(tab(1).seps).toStrictEqual([{ name: 'Old', box: false }])
      expect(bar().slice(0, 2)).toStrictEqual(['[Old]', '1'])
    })

    test('a separator added on a container head row goes above the container', () => {
      setup()
      box(2, 3, 'Box')
      Tabs.addSep(tab(2), 0)
      expect(marks()).toStrictEqual(['2<{Box', '3}'])
      expect(Tabs.sepEditing()).toStrictEqual([2, 0])
      expect(bar().slice(0, 4)).toStrictEqual(['1', '[]', '{Box}:top0', '2:mid0'])
    })
  })

  describe('settings', () => {
    // As the browser reports a tab that became active
    function activate(id: ID) {
      const handlers: Record<string, (...args: any[]) => any> = {}
      for (const name of [
        'onCreated',
        'onUpdated',
        'onRemoved',
        'onMoved',
        'onDetached',
        'onAttached',
        'onActivated',
      ]) {
        ;(browser.tabs as any)[name] = {
          addListener: (fn: (...args: any[]) => any) => (handlers[name] = fn),
          removeListener: vi.fn(),
        }
      }
      Tabs.setupTabsListeners()
      handlers.onActivated({ windowId: 10, tabId: id, previousTabId: D.NOID })
      Tabs.resetTabsListeners()
    }

    test('without asking for a name, a new separator or container opens no name input', async () => {
      Settings.state.tabsSepsNameOnCreate = false
      setup()
      Tabs.sepEdit.key = ''
      Tabs.addSep(tab(2))
      await Tabs.boxSelected([4, 5])
      expect(marks()).toStrictEqual(['2<', '4{', '5}'])
      expect(Tabs.sepEditing()).toBeUndefined()
      // the head's Rename still opens it
      Tabs.editSep(tab(4), 0)
      expect(Tabs.sepEditing()).toStrictEqual([4, 0])
    })

    test('with auto-opening off, a tab activated in a folded group leaves it folded', () => {
      setup([{ id: 9 }, { id: 10 }])
      sep(9, 'Low', true)
      Settings.state.tabsSepsAutoExpand = false
      activate(10)
      expect(Tabs.activeId).toBe(10)
      expect(tab(9).seps?.[0].folded).toBe(true)
      expect(list()).toStrictEqual(['8', '[Low+2]'])

      // a click on the head still opens it
      Tabs.foldSep(tab(9), 0, false)
      expect(list()).toStrictEqual(['8', '[Low]', '9', '10'])

      Settings.state.tabsSepsAutoExpand = true
      Tabs.foldSep(tab(9), 0, true)
      activate(9)
      expect(tab(9).seps?.[0].folded).toBeUndefined()
    })
  })

  describe('a tab that closes', () => {
    const hidden = () => Tabs.list.filter(t => Tabs.hiddenBySep(t)).map(t => t.id)

    test('a tab is hidden by a folded group around it or around a tab above it in the tree', () => {
      setup([{ id: 9, parentId: 8 }, { id: 10 }])
      sep(2, 'Dev', true)
      sep(5, 'Uni')
      sep(8, 'Low', true)
      sep(10, 'End')
      expect(hidden()).toStrictEqual([2, 3, 4, 6, 7, 8, 9])
      // icon-only pinned tabs draw no separators; the section tabs are drawn in the panel
      Settings.state.pinnedTabsList = false
      expect(hidden()).toStrictEqual([8, 9])
      Tabs.foldSep(tab(8), 0, false)
      expect(hidden()).toStrictEqual([])
    })

    test('the tab that takes over is not one a folded group hides, unless no other is left', () => {
      setup([{ id: 9 }, { id: 10 }, { id: 11 }])
      sep(9, 'Low', true)
      sep(11, 'End')
      // 'next': below 8 lie 9 and 10, folded
      expect(Tabs.findSuccessorTab(tab(8))?.id).toBe(11)
      // the last tab goes up past them
      expect(Tabs.findSuccessorTab(tab(11))?.id).toBe(8)
      // a pinned tab skips the pinned tabs a folded group hides
      sep(5, 'Pin', true)
      expect(Tabs.findSuccessorTab(tab(1))?.id).toBe(4)
      // only the folded ones are left
      expect(Tabs.findSuccessorTab(tab(8), [5, 11, 1, 2, 3, 4, 6, 7])?.id).toBe(9)
    })

    test('with the previously active tab, a folded group is skipped as a folded branch is', () => {
      Settings.state.activateAfterClosing = 'prev_act'
      Settings.updPrecalcSettings()
      setup([{ id: 9 }, { id: 10 }, { id: 11 }])
      sep(9, 'Low')
      Tabs.writeActiveTabsHistory(tab(8), tab(9))
      Tabs.writeActiveTabsHistory(tab(9), tab(11))
      expect(Tabs.findSuccessorTab(tab(11))?.id).toBe(9)
      Tabs.foldSep(tab(9), 0, true)
      expect(Tabs.findSuccessorTab(tab(11))?.id).toBe(8)
    })
  })

  describe('the door', () => {
    test('it reads separators and sets them; a missing field leaves them', async () => {
      setup()
      setupExternalFolds()
      const door = listener as Listener
      sep(2, 'Dev')

      const tree = (await door({ type: 'sidebery-tree', windowId: 10 }, {})) as any[]
      expect(tree.find(t => t.id === 2)).toMatchObject({ sep: 'Dev', sepFolded: false })
      expect(tree.find(t => t.id === 3)).toMatchObject({ sep: null, sepFolded: false })

      await expect(door({ type: 'sidebery-set', tabId: 2, color: 'red' }, {})).resolves.toBe(true)
      expect(names(2)).toStrictEqual(['Dev'])
      await expect(door({ type: 'sidebery-set', tabId: 2, sepFolded: true }, {})).resolves.toBe(
        true
      )
      expect(tab(2).seps).toStrictEqual([{ name: 'Dev', folded: true, box: false }])
      await expect(door({ type: 'sidebery-set', tabId: 4, sep: '' }, {})).resolves.toBe(true)
      expect(names(4)).toStrictEqual([''])
      await expect(door({ type: 'sidebery-set', tabId: 2, sep: null }, {})).resolves.toBe(true)
      expect(tab(2).seps).toBeUndefined()

      const long = 'x'.repeat(Tabs.SEP_NAME_MAX + 1)
      await expect(door({ type: 'sidebery-set', tabId: 3, sep: long }, {})).resolves.toBe(false)
      await expect(door({ type: 'sidebery-set', tabId: 3, sepFolded: 'yes' }, {})).resolves.toBe(
        false
      )
      expect(tab(3).seps).toBeUndefined()

      // a container's end mark, as door v4 sets it
      await expect(door({ type: 'sidebery-set', tabId: 3, sepEnd: true }, {})).resolves.toBe(true)
      expect(ends(3)).toBe(1)
      const tree2 = (await door({ type: 'sidebery-tree', windowId: 10 }, {})) as any[]
      expect(tree2.find(t => t.id === 3)).toMatchObject({ sepEnd: true, sepEnds: 1 })
      expect(tree2.find(t => t.id === 1)).toMatchObject({ sepEnd: false, sepEnds: 0 })
      await expect(door({ type: 'sidebery-set', tabId: 3, sepEnd: 1 }, {})).resolves.toBe(false)
      await expect(door({ type: 'sidebery-set', tabId: 3, sepEnd: false }, {})).resolves.toBe(true)
      expect(ends(3)).toBe(0)
    })

    test('it reads and sets every head and the count of ends', async () => {
      setup()
      setupExternalFolds()
      const door = listener as Listener
      box(1, 3, 'Out')
      box(1, 3, 'In')
      Tabs.foldSep(tab(1), 1, true)

      const tree = (await door({ type: 'sidebery-tree', windowId: 10 }, {})) as any[]
      expect(tree.find(t => t.id === 1)).toMatchObject({
        seps: [
          { name: 'Out', folded: false, box: true },
          { name: 'In', folded: true, box: true },
        ],
        sepEnds: 0,
        // door v4 sees the outermost head
        sep: 'Out',
        sepFolded: false,
        sepEnd: false,
      })
      expect(tree.find(t => t.id === 3)).toMatchObject({ seps: [], sepEnds: 2, sepEnd: true })

      const heads = [{ name: 'A', box: true }, { name: 'B' }]
      await expect(
        door({ type: 'sidebery-set', tabId: 4, seps: heads, sepEnds: 1 }, {})
      ).resolves.toBe(true)
      expect(tab(4).seps).toStrictEqual([{ name: 'A', box: true }, { name: 'B' }])
      expect(ends(4)).toBe(1)
      // the count of ends wins over the old boolean
      await expect(
        door({ type: 'sidebery-set', tabId: 3, sepEnds: 1, sepEnd: false }, {})
      ).resolves.toBe(true)
      expect(ends(3)).toBe(1)
      // the old key changes the outermost head and leaves the ones inside
      await expect(door({ type: 'sidebery-set', tabId: 1, sep: 'Outer' }, {})).resolves.toBe(true)
      expect(names(1)).toStrictEqual(['Outer', 'In'])
      await expect(door({ type: 'sidebery-set', tabId: 4, seps: null }, {})).resolves.toBe(true)
      expect(tab(4).seps).toBeUndefined()

      const bad = [
        { seps: 'A' },
        { seps: [{ name: 1 }] },
        { seps: [{ name: 'A', folded: 'yes' }] },
        { seps: [{ name: 'A', box: 1 }] },
        { seps: Array.from({ length: Tabs.SEP_DEPTH_MAX + 1 }, () => ({ name: '' })) },
        { sepEnds: -1 },
        { sepEnds: Tabs.SEP_DEPTH_MAX + 1 },
        { sepEnds: '1' },
      ]
      for (const keys of bad) {
        await expect(door({ type: 'sidebery-set', tabId: 5, ...keys }, {})).resolves.toBe(false)
      }
      expect(tab(5).seps).toBeUndefined()
      expect(ends(5)).toBe(0)
    })
  })

  describe('containers', () => {
    test('a container holds only the tabs from its separator to its end mark', () => {
      setup()
      box(2, 3, 'Box')
      // 4 and 5 are below the end: outside; 3's section is drawn in the box
      expect(bar()).toStrictEqual([
        '1',
        '{Box}:top0',
        '2:mid0',
        '3:mid0',
        '6:mid-1',
        '7:end-1',
        '4',
        '5',
      ])

      // folded, it hides 2 and 3 with its 2 tabs, and only those
      Tabs.foldSep(tab(2), 0, true)
      expect(bar()).toStrictEqual(['1', '{Box+4}:solo0', '4', '5'])
    })

    test('marks of 5.7.0.913 read as they showed; a container head with no end is a separator', () => {
      setup()
      Tabs.setSeps(tab(1), [{ name: 'Dev' }])
      Tabs.setSeps(tab(2), [{ name: 'Box' }])
      Tabs.setSepEnd(tab(2), 1)
      Tabs.setSeps(tab(4), [{ name: 'Open', box: true }])
      expect(bar()).toStrictEqual([
        '[Dev]',
        '1',
        '{Box}:top0',
        '2:end0',
        '3',
        '6',
        '7',
        '[Open]',
        '4',
        '5',
      ])
      // an end mark that closes nothing draws nothing
      Tabs.setSepEnd(tab(3), 1)
      expect(bar()[4]).toBe('3')
      Tabs.setSepEnd(tab(3), 0)

      Tabs.settleAllKinds()
      expect([tab(1).seps?.[0].box, tab(2).seps?.[0].box]).toStrictEqual([false, true])
    })

    test('a separator holds the containers below it, to the next separator on its level', () => {
      setup()
      sep(1, 'Dev')
      box(2, 2, 'Box')
      expect(bar()).toStrictEqual(['[Dev]', '1', '{Box}:top0', '2:end0', '3', '6', '7', '4', '5'])
      Tabs.foldSep(tab(1), 0, true)
      expect(bar()).toStrictEqual(['[Dev+7]'])
      Tabs.foldSep(tab(1), 0, false)
      Tabs.foldSep(tab(2), 0, true)
      expect(bar()).toStrictEqual(['[Dev]', '1', '{Box+1}:solo0', '3', '6', '7', '4', '5'])
    })

    test('a container inside a section holds the section rows it was given', () => {
      setup([{ id: 9, parentId: 3 }])
      // 3 > 6 7 9: the box holds 7 only
      box(7, 7, 'In')
      expect(bar()).toStrictEqual(['1', '2', '3', '6', '{In}:top1', '7:end0', '9', '4', '5'])
      Tabs.foldSep(tab(7), 0, true)
      expect(bar()).toStrictEqual(['1', '2', '3', '6', '{In+1}:solo1', '9', '4', '5'])
      // a tab activated in it opens it
      Tabs.showSepGroupOf(tab(7))
      expect(tab(7).seps?.[0].folded).toBeFalsy()
    })

    test('the panel list draws separators and containers; folded tabs are not visible', () => {
      setup([{ id: 10 }, { id: 11 }, { id: 13, parentId: 11 }, { id: 12 }])
      const panel = tabsPanel()
      expect(panel.reactive.sepRows).toBeNull()

      // panel: 8 10 11 > 13, 12; the box holds 10 and 11 with its child
      box(10, 11, 'Read')
      expect(list()).toStrictEqual(['8', '{Read}:top0', '10:mid0', '11:mid0', '13:end0', '12'])
      Tabs.foldSep(tab(10), 0, true)
      expect(list()).toStrictEqual(['8', '{Read+3}:solo0', '12'])
      expect(panel.reactive.visibleTabIds).toStrictEqual([8, 12])

      Tabs.removeSep(tab(10), 0)
      expect(marks()).toStrictEqual([])
      expect(panel.reactive.sepRows).toBeNull()
      expect(panel.reactive.visibleTabIds).toStrictEqual([8, 10, 11, 13, 12])
    })

    test('a folded container counts the tabs of a folded branch in it', () => {
      setup([{ id: 10 }, { id: 11, parentId: 10 }, { id: 12, parentId: 10 }, { id: 13 }])
      box(8, 10, 'Read')
      Tabs.foldTabsBranch(10)
      Tabs.foldSep(tab(8), 0, true)
      // 8, 10 and the 2 tabs its fold hides
      expect(list()).toStrictEqual(['{Read+4}:solo0', '13'])
    })

    test('a tab leaving a container hands its marks on, within the container only', () => {
      setup()
      box(2, 4, 'Box')

      // the end tab goes: the tab before it ends the box
      Tabs.handOverSep(tab(4), { leavesScope: true })
      expect(marks()).toStrictEqual(['2{Box', '3}'])

      // the head goes: the next tab heads the box, never one past its end
      Tabs.handOverSep(tab(2), { leavesScope: true })
      expect(marks()).toStrictEqual(['3{Box}'])

      // its only tab moves among the same siblings: it takes the box along; leaving them, it goes
      Tabs.handOverSep(tab(3), { leaving: new Set([3]) })
      expect(marks()).toStrictEqual(['3{Box}'])
      Tabs.handOverSep(tab(3), { leaving: new Set([3]), leavesScope: true })
      expect(marks()).toStrictEqual([])
    })

    test('a whole container that goes leaves no mark behind', () => {
      setup()
      box(1, 4, 'Out')
      box(2, 3, 'In')
      // 2 and 3 are unpinned together: In goes, Out stays as it is
      Tabs.handOverSeps([tab(2), tab(3)], { leaving: new Set([2, 3]), leavesScope: true })
      expect(marks()).toStrictEqual(['1{Out', '4}'])
    })

    test('a whole container moved together keeps both marks', () => {
      setup()
      box(2, 3, 'Box')
      Tabs.handOverSeps([tab(2), tab(3)], { leaving: new Set([2, 3]) })
      expect(marks()).toStrictEqual(['2{Box', '3}'])

      // only the head and the end move away: the tab between them is the box now
      Tabs.setSepEnd(tab(3), 0)
      Tabs.setSepEnd(tab(4), 1)
      Tabs.handOverSeps([tab(2), tab(4)], { leaving: new Set([2, 4]) })
      expect(marks()).toStrictEqual(['3{Box}'])
    })

    test('a head row drags the tabs of its group, those of inner groups too', () => {
      setup([{ id: 10 }, { id: 11 }, { id: 12 }, { id: 13 }])
      // panel: 8, 10..13; Out holds 10..12, In holds 11, Line runs from 13 on
      box(10, 12, 'Out')
      box(11, 11, 'In')
      sep(13, 'Line')
      const ids = (id: ID, i: number) => Tabs.sepGroupTabs(tab(id), i).map(t => t.id)
      expect(ids(10, 0)).toStrictEqual([10, 11, 12])
      expect(ids(11, 0)).toStrictEqual([11])
      expect(ids(13, 0)).toStrictEqual([13])
      expect(ids(8, 0)).toStrictEqual([])
    })

    test('a drop right under a container end, at its level, lands in the container', () => {
      setup([{ id: 10 }, { id: 11 }, { id: 12, parentId: 11 }])
      box(8, 11, 'Read')
      // under 11's child, at 11's level
      expect(Tabs.boxEndBefore(D.NOID, 12)).toBe(11)
      // inside 11's branch it is not the container's end
      expect(Tabs.boxEndBefore(11, 12)).toBe(D.NOID)
      expect(Tabs.boxEndBefore(D.NOID, 10)).toBe(D.NOID)
    })
  })

  describe('a new container', () => {
    test('selected tabs next to each other become a container where they are', async () => {
      setup()
      await Tabs.boxSelected([3, 4, 6])
      // 6 is in 3's section: it goes along with 3
      expect(marks()).toStrictEqual(['3{', '4}'])
      expect(Tabs.sepEditing()).toStrictEqual([3, 0])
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

    test('one tab gets a container, in the pinned list and in the panel', async () => {
      setup([{ id: 10 }])
      await Tabs.boxSelected([2])
      await Tabs.boxSelected([10])
      expect(marks()).toStrictEqual(['2{}', '10{}'])
      expect(bar().slice(0, 4)).toStrictEqual(['1', '{}:top0', '2:end0', '3'])
      expect(list()).toStrictEqual(['8', '{}:top0', '10:end0'])
    })

    test('a branch gets a container around its top tab', async () => {
      setup([{ id: 10 }, { id: 11, parentId: 10 }, { id: 12 }])
      await Tabs.boxSelected([10, 11])
      expect(marks()).toStrictEqual(['10{}'])
      expect(list()).toStrictEqual(['8', '{}:top0', '10:mid0', '11:end0', '12'])
    })

    test('selected tabs apart move together under the first one, then become a container', async () => {
      setup()
      await Tabs.boxSelected([1, 4])
      expect(Tabs.list.filter(t => t.pinned).map(t => t.id)).toStrictEqual([1, 4, 2, 3, 5])
      expect(bar()).toStrictEqual(['{}:top0', '1:mid0', '4:end0', '2', '3', '6', '7', '5'])
    })

    test('tabs that are apart keep their branches when they come together', async () => {
      setup([
        { id: 10 },
        { id: 11, parentId: 10 },
        { id: 12 },
        { id: 13 },
        { id: 14, parentId: 13 },
      ])
      await Tabs.boxSelected([10, 13])
      const panel = Tabs.list.filter(t => !t.pinned && (t.id as number) >= 10)
      expect(panel.map(t => [t.id, t.parentId])).toStrictEqual([
        [10, -1],
        [11, 10],
        [13, -1],
        [14, 13],
        [12, -1],
      ])
      expect(marks()).toStrictEqual(['10{', '13}'])
    })

    test('pinned tabs that come together leave the section of a folded one as it is', async () => {
      resetMTabs()
      for (const id of [1, 2]) addMTab({ id, pinned: true })
      addMTab({ id: 3, pinned: true, folded: true })
      addMTab({ id: 6, parentId: 3, invisible: true })
      addMTab({ id: 7, parentId: 3, invisible: true })
      addMTab({ id: 8 })
      Sidebar.recalcTabsPanels()
      Tabs.updateTabsTree()
      Sidebar.recalcVisibleTabs()
      Tabs.setReady(true)
      await Tabs.boxSelected([1, 3])
      const pins = (browser.tabs.update as any).mock.calls.filter((c: any[]) => c[1]?.pinned)
      expect(pins.map((c: any[]) => c[0])).toStrictEqual([])
      expect(Tabs.list.map(t => `${t.id}${t.pinned ? 'p' : ''}`)).toStrictEqual([
        '1p',
        '3p',
        '2p',
        '6',
        '7',
        '8',
      ])
      expect(marks()).toStrictEqual(['1{', '3}'])
    })

    test('tabs of several sections are framed with their heads; nothing moves', async () => {
      setup([{ id: 9, parentId: 1 }])
      recalc()
      const order = Tabs.list.map(t => t.id)
      const parents = Tabs.list.map(t => t.parentId)
      // 9 is in 1's section, 6 in 3's: the box goes around 1, 2 and 3
      await Tabs.boxSelected([9, 6])
      expect(marks()).toStrictEqual(['1{', '3}'])
      expect(Tabs.list.map(t => t.id)).toStrictEqual(order)
      expect(Tabs.list.map(t => t.parentId)).toStrictEqual(parents)
      expect(browser.tabs.move).not.toHaveBeenCalled()
    })

    test('a section row and a pinned tab below it: the box runs from that head to the tab', async () => {
      setup()
      await Tabs.boxSelected([7, 4])
      expect(marks()).toStrictEqual(['3{', '4}'])
      expect(browser.tabs.move).not.toHaveBeenCalled()
    })

    test('tabs of one branch at different depths are framed at the level they share', async () => {
      // 10 > (11 > 12), 13
      setup([
        { id: 10 },
        { id: 11, parentId: 10 },
        { id: 12, parentId: 11 },
        { id: 13, parentId: 10 },
      ])
      await Tabs.boxSelected([12, 13])
      expect(marks()).toStrictEqual(['11{', '13}'])
      expect(list()).toStrictEqual(['8', '10', '{}:top1', '11:mid1', '12:mid1', '13:end1'])
      expect(browser.tabs.move).not.toHaveBeenCalled()
    })

    test('a range from a section into the panel gets a container in each list', async () => {
      setup([{ id: 10 }])
      // from 6 in 3's section down to 8: the range goes over the pinned 4 and 5
      Selection.selectTabsRange(tab(6), tab(8))
      const ids = Selection.ids()
      expect(ids).toStrictEqual([6, 7, 8])
      expect(Selection.rangePinned()).toStrictEqual([4, 5])

      // in the bar from 3, whose section it starts in, to 5; in the panel 8 alone
      await Tabs.boxSelected(ids, 6)
      expect(marks()).toStrictEqual(['3{', '5}', '8{}'])
      expect(browser.tabs.move).not.toHaveBeenCalled()
      // the name goes in first where the menu opened
      expect(Tabs.sepEditing()).toStrictEqual([3, 0])
    })

    test('a range that is over does not count for a later selection of the same tab', async () => {
      setup()
      // from pinned 2 into the section of 3: selects 6, goes over 2 and 3
      Selection.selectTabsRange(tab(2), tab(6))
      Selection.resetSelection()
      Selection.selectTab(6)
      expect(Selection.rangePinned()).toStrictEqual([])
      await Tabs.boxSelected([6], 6)
      expect(marks()).toStrictEqual(['6{}'])
    })

    test('the menu frames the rows of each list, its own first', async () => {
      setup()
      // a section row of the bar and a panel row, the panel row picked last; the menu on 6
      Selection.selectTab(6)
      Selection.selectTab(8)
      Tabs.menuRow.id = 6
      const opts = tabsMenuOptions.sepAdd?.() as { onClick?: () => void }[]
      opts[opts.length - 1].onClick?.()
      await vi.waitFor(() => expect(marks()).toStrictEqual(['6{}', '8{}']))
      expect(Tabs.sepEditing()).toStrictEqual([6, 0])
    })

    test('the name typed for the container of one list goes on the other one too', async () => {
      setup([{ id: 10 }])
      await Tabs.boxSelected([6, 8, 10], 10)
      expect(marks()).toStrictEqual(['6{}', '8{', '10}'])
      expect(Tabs.sepEditing()).toStrictEqual([8, 0])
      Tabs.renameSep(tab(8), 0, 'Work')
      expect(names(6)).toStrictEqual(['Work'])
      expect(names(8)).toStrictEqual(['Work'])
      // later names stay apart
      Tabs.renameSep(tab(6), 0, 'Home')
      expect(names(8)).toStrictEqual(['Work'])
    })

    test('the name being typed stays with its head when another head comes before it', async () => {
      setup()
      sep(1, 'Dev')
      await Tabs.boxSelected([2])
      expect(Tabs.sepEditing()).toStrictEqual([2, 0])
      // 1 goes away: its separator comes to 2, before the new container
      Tabs.handOverSep(tab(1))
      expect(marks()).toStrictEqual(['2<Dev{}'])
      expect(Tabs.sepEditing()).toStrictEqual([2, 1])
    })

    test('with rows of the bar and of the panel selected, each list gets its own box', async () => {
      setup([{ id: 10 }])
      await Tabs.boxSelected([2, 8, 10], 10)
      expect(marks()).toStrictEqual(['2{}', '8{', '10}'])
      expect(browser.tabs.move).not.toHaveBeenCalled()
    })
  })

  describe('containers in containers', () => {
    test('a box made inside a box leaves the outer one whole', async () => {
      setup()
      box(1, 4, 'Out')
      await Tabs.boxSelected([2])
      expect(marks()).toStrictEqual(['1{Out', '2{}', '4}'])
      expect(bar()).toStrictEqual([
        '{Out}:top0',
        '1:mid0',
        '{}:mid0,top0',
        '2:mid0,end0',
        '3:mid0',
        '6:mid-1',
        '7:mid-1',
        '4:end0',
        '5',
      ])
    })

    test('the inner box may start or end on the same tab as the outer one', async () => {
      setup()
      box(1, 4, 'Out')
      await Tabs.boxSelected([1, 2])
      expect(marks()).toStrictEqual(['1{Out{', '2}', '4}'])
      expect(Tabs.sepEditing()).toStrictEqual([1, 1])
      await Tabs.boxSelected([4])
      expect(marks()).toStrictEqual(['1{Out{', '2}', '4{}}'])

      const panel = tabsPanel()
      const rows = Tabs.pinnedRows(panel.reactive.pinnedTabIds, panel.reactive.pinnedBranches)
      const last = rows.find(r => r.kind === 'tab' && r.id === 4)
      // two frames end on 4: the outer one a step lower, the row a step taller
      expect(last?.ends).toBe(2)
      expect(last?.boxes).toStrictEqual([
        { x: 0, pos: 'end', o: 1, d: 1 },
        { x: 0, pos: 'end', o: 0, d: 0 },
      ])
      const head = rows.find(r => r.kind === 'sep' && r.id === 1 && r.i === 1)
      expect(head?.boxes).toStrictEqual([
        { x: 0, pos: 'mid', o: 1, d: 0 },
        { x: 0, pos: 'top', o: 0, d: 0 },
      ])
    })

    test('a box around the tabs of a box holds it', async () => {
      setup()
      box(1, 2, 'Old')
      await Tabs.boxSelected([1, 2])
      expect(marks()).toStrictEqual(['1{{Old', '2}}'])
      expect(bar().slice(0, 4)).toStrictEqual([
        '{}:top0',
        '{Old}:mid0,top0',
        '1:mid0,mid0',
        '2:end0,end0',
      ])
    })

    test('a box under a separator goes inside its group', async () => {
      setup()
      sep(1, 'Dev')
      await Tabs.boxSelected([1, 2])
      expect(marks()).toStrictEqual(['1<Dev{', '2}'])
    })

    test('a box that would cut through a group takes its tabs from it', async () => {
      setup()
      box(2, 4, 'Old')
      // 1 is outside Old, 2 and 3 inside: Old keeps 4
      await Tabs.boxSelected([1, 2, 3])
      expect(marks()).toStrictEqual(['1{', '3}', '4{Old}'])
    })

    test('a separator between the tabs of a new box stays in it, where it is', async () => {
      setup()
      sep(2, 'Dev')
      sep(4, 'Fun')
      // Fun also holds 5: it stays below the box, with no separator
      await Tabs.boxSelected([1, 2, 3, 4])
      expect(marks()).toStrictEqual(['1{', '2<Dev', '4<Fun}'])
      const inBox = ['1:mid0', '[Dev]:mid0', '2:mid0', '3:mid0', '6:mid-1', '7:mid-1']
      expect(bar()).toStrictEqual(['{}:top0', ...inBox, '[Fun]:mid0', '4:end0', '5'])
    })

    test('a box across two groups leaves each the tabs outside it', async () => {
      setup()
      box(1, 2, 'Up')
      box(4, 5, 'Low')
      // 2 ends Up, 4 heads Low
      await Tabs.boxSelected([2, 3, 4])
      expect(marks()).toStrictEqual(['1{Up}', '2{', '4}', '5{Low}'])
    })

    test('folding the outer box hides the inner one; the inner one folds by itself', () => {
      setup()
      box(1, 4, 'Out')
      box(2, 3, 'In')
      Tabs.foldSep(tab(2), 0, true)
      expect(bar()).toStrictEqual(['{Out}:top0', '1:mid0', '{In+4}:mid0,solo0', '4:end0', '5'])
      Tabs.foldSep(tab(1), 0, true)
      expect(bar()).toStrictEqual(['{Out+6}:solo0', '5'])
      // a tab activated in the inner one opens both
      Tabs.showSepGroupOf(tab(3))
      expect(bar().filter(r => r.includes('+'))).toStrictEqual([])
      expect(bar().length).toBe(9)
    })

    test('removing a box takes its own end mark and leaves the others', () => {
      setup()
      box(1, 4, 'Out')
      box(2, 4, 'In')
      Tabs.removeSep(tab(2), 0)
      expect(marks()).toStrictEqual(['1{Out', '4}'])
      box(2, 4, 'In')
      Tabs.removeSep(tab(1), 0)
      expect(marks()).toStrictEqual(['2{In', '4}'])
    })

    test('tabs that go to another window leave a group that stays its marks', () => {
      setup([{ id: 10 }, { id: 11 }, { id: 12 }])
      box(10, 12, 'Box')
      const gone = Tabs.detachTabs([10, 12])
      expect(gone?.tabs.map(t => [t.id, t.seps, t.sepEnd])).toStrictEqual([
        [10, undefined, undefined],
        [12, undefined, undefined],
      ])
      expect(marks()).toStrictEqual(['11{Box}'])
    })

    test('a group that goes to another window whole takes its marks along', () => {
      setup([{ id: 10 }, { id: 11 }, { id: 12 }])
      box(10, 11, 'Box')
      const gone = Tabs.detachTabs([10, 11])
      expect(gone?.tabs.map(t => [t.id, t.seps, t.sepEnd])).toStrictEqual([
        [10, [{ name: 'Box', box: true }], undefined],
        [11, undefined, 1],
      ])
      expect(marks()).toStrictEqual([])
    })

    test('a tab leaving nested boxes hands each mark to the tab that takes its place', () => {
      setup()
      box(1, 4, 'Out')
      box(1, 2, 'In')
      // 1 heads both: Out and In go to 2, which is now all of In
      Tabs.handOverSep(tab(1), { leavesScope: true })
      expect(marks()).toStrictEqual(['2{Out{In}', '4}'])
      // 2 goes: In goes with it, Out goes on to 3
      Tabs.handOverSep(tab(2), { leavesScope: true })
      expect(marks()).toStrictEqual(['3{Out', '4}'])
    })
  })

  describe('taking tabs out of a container', () => {
    test('tabs at its start or end stay where they are and the container shrinks', async () => {
      setup()
      box(1, 4, 'Box')
      expect(Tabs.outTabs([1, 5]).map(t => t.id)).toStrictEqual([1])
      expect(Tabs.outTabs([5])).toStrictEqual([])

      await Tabs.takeOut([1])
      expect(marks()).toStrictEqual(['2{Box', '4}'])
      await Tabs.takeOut([4])
      expect(marks()).toStrictEqual(['2{Box', '3}'])
      expect(browser.tabs.move).not.toHaveBeenCalled()
      // the last tabs in it: the container goes
      await Tabs.takeOut([2, 3])
      expect(marks()).toStrictEqual([])
    })

    test('a separator in it that keeps tabs stays in it when its first tabs go', async () => {
      setup()
      box(1, 4, 'Box')
      sep(1, 'S')
      await Tabs.takeOut([1])
      expect(marks()).toStrictEqual(['2{Box<S', '4}'])
    })

    test('so does one that starts on the second of two tabs that go', async () => {
      setup()
      box(1, 4, 'Box')
      sep(2, 'S')
      await Tabs.takeOut([1, 2])
      expect(marks()).toStrictEqual(['3{Box<S', '4}'])
    })

    test('a separator in it that goes whole with its tabs leaves with them', async () => {
      setup()
      box(1, 4, 'Box')
      sep(1, 'S')
      sep(2, 'T')
      await Tabs.takeOut([1])
      expect(marks()).toStrictEqual(['1<S', '2{Box<T', '4}'])
    })

    test('a tab from its middle moves below it', async () => {
      setup()
      box(1, 4, 'Box')
      await Tabs.takeOut([2])
      expect(Tabs.list.filter(t => t.pinned).map(t => t.id)).toStrictEqual([1, 3, 4, 2, 5])
      expect(marks()).toStrictEqual(['1{Box', '4}'])
    })

    test('a tab leaves the innermost container only', async () => {
      setup()
      box(1, 4, 'Out')
      box(2, 4, 'In')
      // 4 ends both: out of In, it still ends Out
      await Tabs.takeOut([4])
      expect(marks()).toStrictEqual(['1{Out', '2{In', '3}', '4}'])
      // 3 is in the middle of nothing: In is 2 and 3
      await Tabs.takeOut([2])
      expect(marks()).toStrictEqual(['1{Out', '3{In}', '4}'])
    })

    test('a tab from the middle of an inner container stays in the outer one', async () => {
      setup()
      box(1, 5, 'Out')
      box(2, 5, 'In')
      await Tabs.takeOut([3])
      // 3 goes below In, which ended on 5 with Out: 3 now ends Out
      expect(Tabs.list.filter(t => t.pinned).map(t => t.id)).toStrictEqual([1, 2, 4, 5, 3])
      expect(marks()).toStrictEqual(['1{Out', '2{In', '5}', '3}'])
    })
  })

  describe('tabs that move by a command', () => {
    test('a tab that lands at the edge of a group it was in stays in it', () => {
      setup()
      box(2, 4, 'Box')
      // 2 goes below 4
      const move = Tabs.beforeMove([tab(2)], new Set([2]))
      expect(marks()).toStrictEqual(['3{Box', '4}'])
      Tabs.list.splice(3, 0, ...Tabs.list.splice(1, 1))
      Tabs.updateTabsIndexes()
      Tabs.afterMove(move)
      expect(Tabs.list.slice(0, 5).map(t => t.id)).toStrictEqual([1, 3, 4, 2, 5])
      expect(marks()).toStrictEqual(['3{Box', '2}'])

      // 3 goes up above 1: it is out
      const up = Tabs.beforeMove([tab(3)], new Set([3]))
      Tabs.list.splice(0, 0, ...Tabs.list.splice(1, 1))
      Tabs.updateTabsIndexes()
      Tabs.afterMove(up)
      expect(marks()).toStrictEqual(['4{Box', '2}'])
    })

    test('a tab that was not in the group does not join it at its edge', () => {
      setup()
      box(2, 4, 'Box')
      const move = Tabs.beforeMove([tab(1)], new Set([1]))
      // 1 goes below 4
      Tabs.list.splice(3, 0, ...Tabs.list.splice(0, 1))
      Tabs.updateTabsIndexes()
      Tabs.afterMove(move)
      expect(marks()).toStrictEqual(['2{Box', '4}'])
    })

    test('an indented tab leaves its marks with the group; an outdented one stays in the box', () => {
      setup([{ id: 10 }, { id: 11 }, { id: 12 }])
      box(10, 11, 'Box')
      // 11 goes under 10: 10 is the whole box, and 11 is drawn in it as its child
      Tabs.reparent([tab(11)], () => {
        tab(11).parentId = 10
        Tabs.updateTabsTree()
      })
      expect(marks()).toStrictEqual(['10{Box}'])
      expect(list()).toStrictEqual(['8', '{Box}:top0', '10:mid0', '11:end0', '12'])

      // and back out: right below its old parent, it stays in the box that tab ended
      Tabs.reparent([tab(11)], () => {
        tab(11).parentId = D.NOID
        Tabs.updateTabsTree()
      })
      expect(marks()).toStrictEqual(['10{Box', '11}'])
    })

    test('after a sort each group keeps the tabs that are still together', () => {
      setup([{ id: 10 }, { id: 11 }, { id: 12 }])
      box(10, 12, 'Out')
      box(10, 11, 'In')
      const panelTabs = () => Tabs.list.filter(t => !t.pinned && t.parentId === D.NOID)
      const snap = Tabs.snapGroups(panelTabs())
      // 8 10 11 12 becomes 8 12 11 10
      const at = tab(10).index
      Tabs.list.splice(at, 3, tab(12), tab(11), tab(10))
      Tabs.updateTabsIndexes()
      Tabs.reseatGroups(snap)
      expect(marks()).toStrictEqual(['12{Out', '11{In', '10}}'])

      // 8 11 12 10: Out keeps all three, In keeps 11, the first of its tabs that are apart now
      const snap2 = Tabs.snapGroups(panelTabs())
      Tabs.list.splice(at, 3, tab(11), tab(12), tab(10))
      Tabs.updateTabsIndexes()
      Tabs.reseatGroups(snap2)
      expect(marks()).toStrictEqual(['11{Out{In}', '10}'])
    })
  })

  describe('group colors', () => {
    const colors = (...ids: ID[]) => ids.map(id => tab(id).customColor)
    const sepColors = () =>
      (tabsPanel().reactive.sepRows ?? []).filter(r => r.kind === 'sep').map(r => r.color)
    // A move as the menu and the keys make it: the tabs with their branches, before a tab
    async function moveTo(ids: ID[], before: ID | undefined, parentId: ID = D.NOID) {
      const items = ids.map(id => ({ id, parentId: tab(id).parentId, panelId: 'p1' }))
      const index = before === undefined ? Tabs.list.length : tab(before).index
      await Tabs.move(items, {}, { panelId: 'p1', index, parentId })
    }

    test('a group color goes to its tabs that have none or its old one', () => {
      setup([
        { id: 10 },
        { id: 11, customColor: 'red' },
        { id: 12 },
        { id: 13, parentId: 12 },
        { id: 14 },
      ])
      box(10, 12, 'Box')
      Tabs.colorSep(tab(10), 0, 'blue')
      expect(tab(10).seps?.[0].color).toBe('blue')
      expect(colors(10, 11, 12, 13, 14)).toStrictEqual(['blue', 'red', 'blue', 'blue', undefined])
      expect(sepColors()).toStrictEqual([D.RGB_COLORS.blue])

      Tabs.colorSep(tab(10), 0, '#2a7fff')
      expect(colors(10, 11, 12, 13)).toStrictEqual(['#2a7fff', 'red', '#2a7fff', '#2a7fff'])
      expect(sepColors()).toStrictEqual(['#2a7fff'])

      // none takes the color off the group and leaves its tabs
      Tabs.colorSep(tab(10), 0, 'toolbar')
      expect(tab(10).seps?.[0].color).toBeUndefined()
      expect(colors(10, 12)).toStrictEqual(['#2a7fff', '#2a7fff'])
      expect(sepColors()).toStrictEqual([undefined])
    })

    test('with the option off a group gets a color and its tabs keep theirs', async () => {
      setup([{ id: 10 }, { id: 11 }, { id: 12 }])
      Settings.state.tabsSepsColor = false
      box(10, 11, 'Box')
      Tabs.colorSep(tab(10), 0, 'blue')
      expect(tab(10).seps?.[0].color).toBe('blue')
      expect(colors(10, 11)).toStrictEqual([undefined, undefined])
      await moveTo([12], 11)
      expect(colors(12)).toStrictEqual([undefined])
    })

    test('saved data keeps a group color; one that cannot be drawn is dropped', () => {
      const read = Tabs.readMarks({
        seps: [
          { name: 'A', box: true, color: 'blue' },
          { name: 'B', box: false, color: '#00AA11' },
          { name: 'C', color: 'url(x)' } as SepHead,
        ],
      })
      expect(read.seps).toStrictEqual([
        { name: 'A', box: true, color: 'blue' },
        { name: 'B', box: false, color: '#00AA11' },
        { name: 'C' },
      ])
    })

    test('a tab moved into a colored group takes its color, with its branch', async () => {
      setup([
        { id: 10 },
        { id: 11 },
        { id: 12 },
        { id: 13, customColor: 'green' },
        { id: 14, parentId: 13 },
      ])
      box(10, 11, 'Box')
      Tabs.colorSep(tab(10), 0, 'blue')
      await moveTo([13, 14], 11)
      expect(Tabs.list.slice(-5).map(t => t.id)).toStrictEqual([10, 13, 14, 11, 12])
      expect(marks()).toStrictEqual(['10{Box', '11}'])
      expect(colors(13, 14)).toStrictEqual(['blue', 'blue'])
      // and out again: it keeps the color, and the group keeps its own
      await moveTo([13, 14], undefined)
      expect(colors(13, 14, 10)).toStrictEqual(['blue', 'blue', 'blue'])
    })

    test('a tab moved within its group, or a whole group moved, keeps its color', async () => {
      setup([{ id: 10 }, { id: 11 }, { id: 12 }, { id: 20 }])
      box(10, 12, 'Box')
      Tabs.colorSep(tab(10), 0, 'blue')
      Tabs.setCustomColor([11], 'red')
      await moveTo([11], 10)
      expect(marks()).toStrictEqual(['11{Box', '12}'])
      expect(colors(11)).toStrictEqual(['red'])
      await moveTo([11, 10, 12], undefined)
      expect(Tabs.list.slice(-4).map(t => t.id)).toStrictEqual([20, 11, 10, 12])
      expect(marks()).toStrictEqual(['11{Box', '12}'])
      expect(colors(11, 10, 12, 20)).toStrictEqual(['red', 'blue', 'blue', undefined])
    })

    test('the innermost colored group it was not in gives the color', async () => {
      setup([{ id: 10 }, { id: 11 }, { id: 12 }, { id: 13 }, { id: 20 }, { id: 21 }])
      box(10, 13, 'Out')
      box(11, 12, 'In')
      Tabs.colorSep(tab(10), 0, 'blue')
      Tabs.setCustomColor([13], 'red')
      // 13 was in Out: going into In, which has no color, it keeps its own
      await moveTo([13], 12)
      expect(colors(13)).toStrictEqual(['red'])
      // 20 was in neither: In has no color, so Out gives it
      await moveTo([20], 12)
      expect(colors(20)).toStrictEqual(['blue'])
      Tabs.colorSep(tab(11), 0, 'yellow')
      await moveTo([21], 12)
      expect(colors(21)).toStrictEqual(['yellow'])
    })

    test('a tab pinned or moved into a colored container in the pinned list takes its color', async () => {
      setup()
      box(1, 2, 'Pins')
      Tabs.colorSep(tab(1), 0, 'blue')
      const pinTo = async (id: ID, before: ID) => {
        const items = [{ id, parentId: tab(id).parentId, panelId: 'p1' }]
        const dst = { panelId: 'p1', index: tab(before).index, parentId: D.NOID, pinned: true }
        await Tabs.move(items, {}, dst)
      }
      // within the pinned list
      await pinTo(4, 2)
      expect(marks()).toStrictEqual(['1{Pins', '2}'])
      expect(colors(4)).toStrictEqual(['blue'])
      // from the panel
      await pinTo(8, 2)
      expect(tab(8).pinned).toBe(true)
      expect(Tabs.list.slice(0, 4).map(t => t.id)).toStrictEqual([1, 4, 8, 2])
      expect(colors(8)).toStrictEqual(['blue'])
      expect(colors(3, 5)).toStrictEqual([undefined, undefined])
    })

    test('a tab dropped on the head row of a colored group takes its color', async () => {
      setup([{ id: 10 }, { id: 11 }, { id: 12 }])
      box(10, 11, 'Box')
      Tabs.colorSep(tab(10), 0, 'blue')
      // as moveSeps and takeSeps do around the move of a drop on the head row
      const note = Tabs.noteGroups([tab(12)])
      await Tabs.move(
        [{ id: 12, parentId: D.NOID, panelId: 'p1' }],
        {},
        {
          panelId: 'p1',
          index: tab(10).index,
          parentId: D.NOID,
          sepsDone: true,
        }
      )
      expect(colors(12)).toStrictEqual([undefined])
      Tabs.takeHeads(tab(12), tab(10))
      Tabs.colorJoined(note)
      expect(marks()).toStrictEqual(['12{Box', '11}'])
      expect(colors(12)).toStrictEqual(['blue'])
    })

    test('the door reads and sets group colors; a head with no color key keeps its color', async () => {
      setup()
      setupExternalFolds()
      const door = listener as Listener
      box(2, 3, 'Box')
      Tabs.colorSep(tab(2), 0, 'blue')
      const tree = (await door({ type: 'sidebery-tree', windowId: 10 }, {})) as any[]
      expect(tree.find(t => t.id === 2).seps).toStrictEqual([
        { name: 'Box', folded: false, box: true, color: 'blue' },
      ])
      sep(4, 'Plain')
      const tree2 = (await door({ type: 'sidebery-tree', windowId: 10 }, {})) as any[]
      expect(tree2.find(t => t.id === 4).seps[0].color).toBeNull()

      const set = (seps: unknown) => door({ type: 'sidebery-set', tabId: 2, seps }, {})
      // door v5 says nothing of colors
      await expect(set([{ name: 'Box', folded: true, box: true }])).resolves.toBe(true)
      expect(tab(2).seps).toStrictEqual([{ name: 'Box', folded: true, box: true, color: 'blue' }])
      // another head in that place does not take it
      await expect(set([{ name: 'Other', box: true }])).resolves.toBe(true)
      expect(tab(2).seps).toStrictEqual([{ name: 'Other', box: true }])
      await expect(set([{ name: 'Box', box: true, color: '#00aa11' }])).resolves.toBe(true)
      expect(tab(2).seps?.[0].color).toBe('#00aa11')
      // a color from the door does not go to the tabs: the other machine sends their colors
      expect(tab(3).customColor).toBe('blue')
      await expect(set([{ name: 'Box', box: true, color: null }])).resolves.toBe(true)
      expect(tab(2).seps).toStrictEqual([{ name: 'Box', box: true }])
      await expect(set([{ name: 'Box', box: true, color: 'url(x)' }])).resolves.toBe(false)
      await expect(set([{ name: 'Box', box: true, color: 3 }])).resolves.toBe(false)
    })
  })

  describe('tree colors', () => {
    const colors = (...ids: ID[]) => ids.map(id => tab(id).customColor)

    test('a color set on a parent goes to the tabs under it that have none or its old one', () => {
      setup([
        { id: 10 },
        { id: 11, parentId: 10 },
        { id: 12, parentId: 11 },
        { id: 13, parentId: 10, customColor: 'red' },
        { id: 14 },
      ])
      Tabs.colorTrees([10], 'blue')
      expect(colors(10, 11, 12, 13, 14)).toStrictEqual(['blue', 'blue', 'blue', 'red', undefined])
      Tabs.colorTrees([10], 'green')
      expect(colors(10, 11, 12, 13)).toStrictEqual(['green', 'green', 'green', 'red'])
      // none takes the color off the parent only
      Tabs.colorTrees([10], 'toolbar')
      expect(colors(10, 11, 12, 13)).toStrictEqual([undefined, 'green', 'green', 'red'])
      // a pinned tab colors its section
      Tabs.colorTrees([3], 'blue')
      expect(colors(3, 6, 7, 4)).toStrictEqual(['blue', 'blue', 'blue', undefined])
    })

    test('without inherited colors only the tab takes the color', () => {
      setup([{ id: 10 }, { id: 11, parentId: 10 }])
      Settings.state.inheritCustomColor = false
      Tabs.colorTrees([10], 'blue')
      expect(colors(10, 11)).toStrictEqual(['blue', undefined])
    })
  })

  describe('middle click in a pinned container', () => {
    const asPinned = () => Tabs.list.filter(t => Tabs.middleAsPinned(t)).map(t => t.id)

    test('every row in it follows the pinned tab action, a section head outside does not', () => {
      setup([{ id: 10 }, { id: 11 }])
      box(10, 11, 'Panel')
      expect(asPinned()).toStrictEqual([1, 2, 4, 5])
      // 3 heads the section of 6 and 7
      box(3, 4, 'Pins')
      expect(asPinned()).toStrictEqual([1, 2, 3, 4, 5, 6, 7])
      Settings.state.pinnedBoxMiddleClick = false
      expect(asPinned()).toStrictEqual([1, 2, 4, 5])
    })

    test('a separator does not count, nor "unpin" for a tab that is not pinned', () => {
      setup()
      sep(3, 'Line')
      expect(asPinned()).toStrictEqual([1, 2, 4, 5])
      Tabs.setSeps(tab(3), undefined)
      box(3, 3, 'Pins')
      Settings.state.tabPinnedMiddleClick = 'unpin'
      expect(asPinned()).toStrictEqual([1, 2, 3, 4, 5])
    })
  })

  describe('unloading folded groups', () => {
    const MIN = 60_000
    const discard = vi.fn((_ids: ID[]) => Promise.resolve())

    beforeEach(() => {
      vi.useFakeTimers()
      discard.mockClear()
      ;(browser.tabs as any).discard = discard
    })
    afterEach(() => {
      vi.useRealTimers()
    })
    // The sidebar's timer
    function pass(minutes: number) {
      for (let k = 0; k < minutes * 2; k++) {
        vi.setSystemTime(Date.now() + MIN / 2)
        Tabs.unloadFoldedSeps()
      }
    }

    test('a folded group unloads its tabs and their branches after the delay', () => {
      setup([{ id: 10 }, { id: 11 }])
      box(3, 4, 'Pins')
      Tabs.foldSep(tab(3), 0, true)
      pass(30)
      expect(discard).not.toHaveBeenCalled()

      Tabs.setSepUnload(tab(3), 0, true)
      pass(9)
      expect(discard).not.toHaveBeenCalled()
      pass(2)
      expect(discard.mock.calls[0][0].sort()).toStrictEqual([3, 4, 6, 7])
    })

    test('opening the group starts the delay again; an open group keeps its tabs', () => {
      setup()
      box(1, 2, 'Pins')
      Tabs.setSepUnload(tab(1), 0, true)
      pass(30)
      Tabs.foldSep(tab(1), 0, true)
      pass(8)
      Tabs.foldSep(tab(1), 0, false)
      Tabs.foldSep(tab(1), 0, true)
      pass(8)
      expect(discard).not.toHaveBeenCalled()
      pass(3)
      expect(discard).toHaveBeenCalled()
    })

    test('a tab that is active, plays sound, was just used or is unloaded is left alone', () => {
      setup()
      box(1, 5, 'Pins')
      Tabs.setSepUnload(tab(1), 0, true)
      Tabs.foldSep(tab(1), 0, true)
      tab(1).active = true
      tab(2).audible = true
      tab(4).discarded = true
      pass(8)
      tab(5).lastActivity = Date.now()
      pass(3)
      expect(discard.mock.calls[0][0].sort()).toStrictEqual([3, 6, 7])
      discard.mockClear()
      Settings.state.pinnedNoUnload = true
      Tabs.unloadFoldedSeps()
      expect(discard.mock.calls[0][0].sort()).toStrictEqual([6, 7])
    })

    test('the choice outlives a rename, a color, a fold, saved data and a caller of the door', async () => {
      setup()
      setupExternalFolds()
      const door = listener as Listener
      const set = (tabId: ID, seps: unknown) => door({ type: 'sidebery-set', tabId, seps }, {})
      const unloads = (id: ID) => (tab(id).seps ?? []).map(h => !!h.unload)
      box(1, 2, 'Pins')
      Tabs.setSepUnload(tab(1), 0, true)
      Tabs.renameSep(tab(1), 0, 'New')
      Tabs.colorSep(tab(1), 0, 'blue')
      Tabs.foldSep(tab(1), 0, true)
      expect(unloads(1)).toStrictEqual([true])
      expect(Tabs.readMarks({ seps: tab(1).seps }).seps?.[0].unload).toBe(true)

      // Tab Mirror says nothing of it: a fold, a rename
      await set(1, [{ name: 'New', folded: false, box: true, color: 'blue' }])
      await set(1, [{ name: 'Newer', folded: false, box: true, color: 'blue' }])
      expect(unloads(1)).toStrictEqual([true])
      // the head goes to another tab, cleared first or set first
      await set(1, null)
      await set(2, [{ name: 'Newer', box: true }])
      expect(unloads(2)).toStrictEqual([true])
      await set(1, [{ name: 'Newer', box: true }])
      await set(2, null)
      expect(unloads(1)).toStrictEqual([true])
      // a group with another name does not get it
      await set(4, [{ name: 'Else', box: true }])
      expect(unloads(4)).toStrictEqual([false])
      // a group taken away leaves nothing to a later one of its name
      vi.advanceTimersByTime(11_000)
      await set(1, null)
      vi.advanceTimersByTime(11_000)
      await set(5, [{ name: 'Newer', box: true }])
      expect(unloads(5)).toStrictEqual([false])

      Tabs.setSepUnload(tab(5), 0, true)
      Tabs.setSepUnload(tab(5), 0, false)
      expect(tab(5).seps).toStrictEqual([{ name: 'Newer', box: true }])
    })
  })

  describe('sorting into groups', () => {
    // Pinned github, proton (with a github child) and crates in the container Forges; pinned
    // gitlab outside it; panel tabs from `more`
    function sortSetup(more: Partial<Tab>[]) {
      addMTab({ id: 1, pinned: true, url: 'https://github.com/MattFor' })
      addMTab({ id: 2, pinned: true, url: 'https://mail.proton.me/' })
      addMTab({ id: 3, pinned: true, url: 'https://crates.io/' })
      addMTab({ id: 4, pinned: true, url: 'https://gitlab.com/' })
      addMTab({ id: 5, parentId: 2, url: 'https://github.com/x/y' })
      for (const t of more) addMTab(t)
      recalc()
      Tabs.setReady(true)
      box(1, 3, 'Forges')
    }
    const homes = (plan: Map<Tab, Tab[]>) =>
      [...plan].map(([home, tabs]) => [home.id, tabs.map(t => t.id)])
    const panelIds = () => tabsPanel().tabs.map(t => t.id)

    test('a loose tab goes under the tab in a group that holds its site, else its domain', () => {
      sortSetup([
        { id: 20, url: 'https://github.com/a' },
        { id: 21, url: 'https://www.crates.io/b' },
        { id: 22, url: 'https://docs.github.com/c' },
        { id: 23, url: 'https://example.org/' },
        { id: 24, url: 'about:blank' },
        { id: 25, url: 'https://gitlab.com/d' },
      ])
      // github: tab 1 holds the site itself, tab 2 only has a child of it
      expect(homes(Tabs.sortPlan(panelIds()))).toStrictEqual([
        [1, [20, 22]],
        [3, [21]],
      ])
    })

    test('a site that two homes hold alike stays where it is', () => {
      sortSetup([{ id: 20, url: 'https://news.example.com/' }])
      tab(1).url = 'https://a.example.com/'
      tab(3).url = 'https://b.example.com/'
      expect(homes(Tabs.sortPlan(panelIds()))).toStrictEqual([])
      expect(homes(Tabs.sortPlan([20]))).toStrictEqual([])
    })

    test('tabs in groups, children and pinned tabs are not sorted', () => {
      sortSetup([
        { id: 20, url: 'https://github.com/a' },
        { id: 21, parentId: 20, url: 'https://github.com/b' },
        { id: 22, url: 'https://example.net/c' },
      ])
      sep(22, 'Mine')
      expect(homes(Tabs.sortPlan([4, 5, 21, 22, 1]))).toStrictEqual([])
      expect(homes(Tabs.sortPlan([20, 21]))).toStrictEqual([[1, [20]]])
    })

    test('sorting nests the tabs with their branches last under their homes', async () => {
      sortSetup([
        { id: 20, url: 'https://github.com/a' },
        { id: 21, parentId: 20, url: 'https://example.org/' },
        { id: 22, url: 'https://crates.io/b' },
        { id: 23, url: 'https://github.com/c' },
      ])
      Tabs.setCustomColor([1], 'green')
      await expect(Tabs.sortIntoGroups(panelIds())).resolves.toBe(3)
      expect([20, 21, 22, 23].map(id => tab(id).parentId)).toStrictEqual([1, 20, 3, 1])
      expect(Tabs.list.filter(t => !t.pinned).map(t => t.id)).toStrictEqual([22, 20, 21, 23, 5])
      // the home's color, as for any tab put under a parent
      expect([20, 21, 23, 22].map(id => tab(id).customColor)).toStrictEqual([
        'green',
        'green',
        'green',
        undefined,
      ])
      expect(homes(Tabs.sortPlan(panelIds()))).toStrictEqual([])
    })
  })

  describe('a closed tab that comes back', () => {
    test('it takes its separator back, past tabs closed with it', () => {
      setup()
      sep(2, 'Dev', true)
      // 2 then 3 close: Dev goes to 3, then to 4
      const record = close(2)
      close(3)
      expect(tab(4).seps).toStrictEqual([{ name: 'Dev', box: false, folded: true }])

      const back = reopen(2, 9, 1, record)
      expect(back.seps).toStrictEqual([{ name: 'Dev', box: false, folded: true }])
      expect(marks()).toStrictEqual(['9<Dev'])
    })

    test('it takes the head as it is now: renamed', () => {
      setup()
      sep(2, 'Dev')
      const record = close(2)
      Tabs.renameSep(tab(3), 0, 'Work')
      reopen(2, 9, 1, record)
      expect(marks()).toStrictEqual(['9<Work'])
    })

    test('a separator removed since stays away', () => {
      setup()
      sep(2, 'Dev')
      const record = close(2)
      Tabs.removeSep(tab(3), 0)
      reopen(2, 9, 1, record)
      expect(marks()).toStrictEqual([])
    })

    test('several tabs that come back leave one head, on the first of them', () => {
      setup()
      box(2, 4, 'Box')
      const record2 = close(2)
      const record3 = close(3)
      expect(marks()).toStrictEqual(['4{Box}'])
      // the browser gives back the last closed first
      reopen(3, 9, 1, record3)
      expect(marks()).toStrictEqual(['9{Box', '4}'])
      reopen(2, 10, 1, record2)
      expect(marks()).toStrictEqual(['10{Box', '4}'])
    })

    test('an end tab takes its end mark back', () => {
      setup()
      box(2, 4, 'Box')
      const record = close(4)
      expect(marks()).toStrictEqual(['2{Box', '3}'])
      reopen(4, 9, 3, record)
      expect(marks()).toStrictEqual(['2{Box', '9}'])
    })

    test('a container that closed with its only tab comes back with it', () => {
      setup()
      box(1, 4, 'Out')
      box(2, 2, 'In')
      const record = close(2)
      expect(marks()).toStrictEqual(['1{Out', '4}'])
      reopen(2, 9, 1, record)
      expect(marks()).toStrictEqual(['1{Out', '9{In}', '4}'])
    })

    test('tabs that come back in the order they closed leave one head and one end', () => {
      setup()
      box(2, 3, 'Box')
      const record2 = close(2)
      const record3 = close(3)
      expect(marks()).toStrictEqual([])
      reopen(2, 9, 1, record2)
      expect(marks()).toStrictEqual(['9{Box'])
      reopen(3, 10, 2, record3)
      expect(marks()).toStrictEqual(['9{Box', '10}'])
      expect(new Set(bar()).size).toBe(bar().length)
    })

    test('so do tabs that closed from the end and come back from the end', () => {
      setup()
      box(2, 3, 'Box')
      const record3 = close(3)
      const record2 = close(2)
      reopen(3, 9, 1, record3)
      reopen(2, 10, 1, record2)
      expect(marks()).toStrictEqual(['10{Box', '9}'])
    })

    test('a tab that comes back away from its group, on the same side, takes nothing', () => {
      setup()
      box(3, 5, 'Box')
      const record3 = close(3)
      expect(marks()).toStrictEqual(['4{Box', '5}'])
      // back at the top of the list: 1 and 2 are between it and the box
      reopen(3, 9, 0, record3)
      expect(marks()).toStrictEqual(['4{Box', '5}'])
    })

    test('nor does an end tab that comes back beyond another tab', () => {
      setup()
      box(1, 3, 'Box')
      const record3 = close(3)
      expect(marks()).toStrictEqual(['1{Box', '2}'])
      // back below 4
      reopen(3, 9, 3, record3)
      expect(Tabs.list.slice(0, 5).map(t => t.id)).toStrictEqual([1, 2, 4, 9, 5])
      expect(marks()).toStrictEqual(['1{Box', '2}'])
    })

    test('a tab that comes back somewhere else takes nothing from the group', () => {
      setup()
      box(2, 4, 'Box')
      const record = close(2)
      // back below the tab that heads the box now
      reopen(2, 9, 4, record)
      expect(marks()).toStrictEqual(['3{Box', '4}'])
      // back in the panel: another list
      const record4 = close(4)
      reopen(4, 10, Tabs.list.length, record4, { pinned: false })
      expect(marks()).toStrictEqual(['3{Box}'])
    })
  })
})

describe('Separators and containers when the browser closes tabs', () => {
  const handlers: Record<string, (...args: any[]) => any> = {}
  beforeEach(() => {
    // the handlers keep timers between events: no test waits on the real clock
    vi.useFakeTimers()
    Tabs.forgetClosedSeps()
    Settings.resetSettings()
    Settings.state.tabsTree = true
    ;(browser as any).sessions = {
      setTabValue: vi.fn(() => Promise.resolve()),
      getTabValue: vi.fn(() => Promise.resolve(undefined)),
      getRecentlyClosed: vi.fn(() => Promise.resolve([])),
      restore: vi.fn(() => Promise.resolve()),
    }
    ;(browser.tabs as any).update = vi.fn(() => Promise.resolve({}))
    ;(browser.tabs as any).move = vi.fn(() => Promise.resolve([]))
    ;(browser.tabs as any).remove = vi.fn(() => Promise.resolve())
    ;(browser.sessions as any).setWindowValue = vi.fn(() => Promise.resolve())
    ;(browser.tabs as any).highlight = vi.fn(() => Promise.resolve())
    ;(browser.tabs as any).moveInSuccession = vi.fn(() => Promise.resolve())
    ;(browser.runtime as any).sendMessage = vi.fn(() => Promise.resolve())
    const events = ['onCreated', 'onUpdated', 'onRemoved', 'onMoved', 'onDetached', 'onAttached']
    for (const n of events) {
      const on = { addListener: (fn: any) => (handlers[n] = fn), removeListener: vi.fn() }
      ;(browser.tabs as any)[n] = on
    }
    ;(browser.tabs as any).onActivated = { addListener: vi.fn(), removeListener: vi.fn() }
    Windows.setCurrentId(10)
    addMPanel({ type: PanelType.tabs, id: 'p1' })
    Sidebar.reactive.nav = [...Sidebar.nav]
    setDefaultMTabPanel('p1')
    Sidebar.setActivePanelId('p1')
  })
  afterEach(async () => {
    // what the handlers left waiting ends here, not in the next test
    await vi.advanceTimersByTimeAsync(3000)
    Tabs.resetTabsListeners()
    Selection.resetSelection()
    Tabs.cancelCachingTabsData()
    Tabs.cancelSavingTabData()
    Tabs.setReady(false)
    Tabs.setRemovedTabs([])
    resetMTabs()
    resetMSidebar()
    Windows.setCurrentId(D.NOID)
    Settings.resetSettings()
    vi.useRealTimers()
  })

  const tab = (id: ID) => Tabs.byId[id] as Tab
  function open(tabs: Partial<Tab>[]) {
    for (const t of tabs) {
      addMTab({ windowId: 10, url: `https://a.example/${t.id}`, title: `t${t.id}`, ...t })
    }
    Sidebar.recalcTabsPanels()
    Tabs.updateTabsTree()
    Sidebar.recalcVisibleTabs()
    Tabs.setReady(true)
    Tabs.setupTabsListeners()
  }
  const close = (id: ID) => handlers.onRemoved(id, { windowId: 10, isWindowClosing: false })
  const marks = () =>
    Tabs.list
      .filter(t => t.seps || t.sepEnd)
      .map(t => {
        const heads = (t.seps ?? []).map(h => (h.box ? '{' : '<') + h.name).join('')
        return `${t.id}${heads}${'}'.repeat(t.sepEnd ?? 0)}`
      })
  const tree = () => Tabs.list.map(t => `${t.id}${t.parentId === D.NOID ? '' : '^' + t.parentId}`)
  const flush = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve()
  }
  // the browser brings a closed tab back under a new id
  const reopen = async (oldId: ID, id: ID, index: number, pinned = false, active = false) => {
    ;(browser.sessions as any).getTabValue = vi.fn(() => Promise.resolve({ id: oldId }))
    handlers.onCreated({
      id,
      windowId: 10,
      index,
      title: `t${oldId}`,
      url: `https://a.example/${oldId}`,
      active,
      pinned,
      status: 'complete',
      discarded: false,
    })
    await flush()
    await vi.advanceTimersByTimeAsync(120)
    await flush()
  }
  // a link opens a tab: the browser makes it last, with the title "New Tab", then loads the page
  const link = async (id: ID, opener: ID, answerAfter: number, stored?: object) => {
    const answer = (ok: (v: unknown) => void) => setTimeout(() => ok(stored), answerAfter)
    ;(browser.sessions as any).getTabValue = vi.fn(() => new Promise(answer))
    handlers.onCreated({
      id,
      windowId: 10,
      index: Tabs.list.length,
      title: 'New Tab',
      url: 'about:blank',
      openerTabId: opener,
      active: true,
      pinned: false,
      status: 'complete',
      discarded: false,
    })
    await vi.advanceTimersByTimeAsync(1000)
    await flush()
  }

  test('a tab a link opens goes under its opener, whatever closed tab had its first title', async () => {
    Settings.state.moveNewTabParent = 'last_child'
    Settings.state.moveNewTab = 'end'
    open([{ id: 1 }, { id: 2 }, { id: 3, parentId: 2 }, { id: 4 }, { id: 5, title: 'New Tab' }])
    close(5)
    // the browser is busy: its answer comes after Sidebery stops waiting for it
    await link(9, 2, 300)
    expect(tree()).toStrictEqual(['1', '2', '3^2', '9^2', '4'])
    // the closed tab is still on record for a real reopen
    expect(Tabs.removedTabs.map(r => r.id)).toStrictEqual([5])
    close(9)
    Tabs.setRemovedTabs(Tabs.removedTabs.filter(r => r.id === 5))
    // and with an answer in time
    await link(10, 2, 10)
    expect(tree()).toStrictEqual(['1', '2', '3^2', '10^2', '4'])
  })

  test('a new tab is drawn after its opener when the pinned list draws tabs under pinned tabs', async () => {
    Settings.state.pinnedTabsPosition = 'panel'
    Settings.state.pinnedTabsList = true
    Settings.state.moveNewTabParent = 'last_child'
    Settings.state.moveNewTab = 'end'
    // 2, 3 and 4 are rows of the pinned list; the panel draws 5, 6 and the folded 7
    open([
      { id: 1, pinned: true },
      { id: 2, parentId: 1 },
      { id: 3, parentId: 1 },
      { id: 4, parentId: 1 },
      { id: 5 },
      { id: 6 },
      { id: 7, folded: true },
      { id: 8, parentId: 7, invisible: true },
    ])
    const panel = Sidebar.panelsById.p1 as TabsPanel
    expect(panel.reactive.pinnedBranches).toStrictEqual({ 1: [2, 3, 4] })
    expect(panel.reactive.visibleTabIds).toStrictEqual([5, 6, 7])
    // the browser makes the tab last, after the hidden 8
    await link(9, 5, 10)
    expect(tree()).toStrictEqual(['1', '2^1', '3^1', '4^1', '5', '9^5', '6', '7', '8^7'])
    expect(panel.reactive.visibleTabIds).toStrictEqual([5, 9, 6, 7])
    // a tab opened from a row of the pinned list is drawn there
    await link(10, 3, 10)
    expect(panel.reactive.pinnedBranches).toStrictEqual({ 1: [2, 3, 10, 4] })
    expect(panel.reactive.visibleTabIds).toStrictEqual([5, 9, 6, 7])
  })

  test('a reopened tab that has an opener still goes back to its place', async () => {
    Settings.state.moveNewTabParent = 'last_child'
    Settings.state.moveNewTab = 'end'
    open([{ id: 1 }, { id: 2 }, { id: 3, parentId: 2 }, { id: 4 }, { id: 5, title: 'New Tab' }])
    close(5)
    // the browser says it kept data for the tab: it is the closed one, back where it was
    await link(9, 2, 10, { id: 5 })
    expect(tree()).toStrictEqual(['1', '2', '3^2', '4', '9'])
    expect(Tabs.removedTabs).toStrictEqual([])
  })

  test('a parent the browser pins leaves its container to the tabs that stay', () => {
    open([
      { id: 1, pinned: true },
      { id: 2 },
      { id: 3 },
      { id: 4, parentId: 3 },
      { id: 5, parentId: 3 },
      { id: 6 },
    ])
    // K holds 3 with its branch, and 6
    Tabs.setSeps(tab(3), [{ name: 'K', box: true }])
    Tabs.setSepEnd(tab(6), 1)
    handlers.onMoved(3, { windowId: 10, fromIndex: 2, toIndex: 1 })
    handlers.onUpdated(3, { pinned: true }, { id: 3, windowId: 10, pinned: true, index: 1 })
    expect(tree()).toStrictEqual(['1', '3', '2', '4^3', '5^3', '6'])
    // 6 alone in K; the pinned tab's section holds no mark
    expect(marks()).toStrictEqual(['6{K}'])
  })

  test('a parent the browser pins leaves its separator and its end to the tabs that stay', () => {
    open([
      { id: 1, pinned: true },
      { id: 2, seps: [{ name: 'B', box: true }] },
      { id: 3, seps: [{ name: 'S', box: false }], sepEnd: 1 },
      { id: 4, parentId: 3 },
      { id: 5, parentId: 3 },
      { id: 6 },
    ])
    handlers.onMoved(3, { windowId: 10, fromIndex: 2, toIndex: 1 })
    handlers.onUpdated(3, { pinned: true }, { id: 3, windowId: 10, pinned: true, index: 1 })
    expect(tree()).toStrictEqual(['1', '3', '2', '4^3', '5^3', '6'])
    // S held 3 alone inside B: it goes; B ends on 2 now
    expect(marks()).toStrictEqual(['2{B}'])
  })

  test('children whose close is cancelled keep their marks', async () => {
    open([
      { id: 1 },
      { id: 2, folded: true },
      { id: 3, parentId: 2, invisible: true },
      { id: 4, parentId: 2, invisible: true },
      { id: 5 },
    ])
    // K holds the two children
    Tabs.setSeps(tab(3), [{ name: 'K', box: true }])
    Tabs.setSepEnd(tab(4), 1)
    close(2)
    await flush()
    expect(Popups.reactive.confirm).toBeTruthy()
    Popups.finishConfirmation(false)
    await flush()
    expect(tree()).toStrictEqual(['1', '3', '4', '5'])
    expect(marks()).toStrictEqual(['3{K', '4}'])
    // 3 closes on its own later: the record of closed tabs holds what it has then
    Tabs.setMarks(tab(3), undefined, 0)
    close(3)
    expect(Tabs.removedTabs.find(r => r.id === 3)?.seps).toBeUndefined()
  })

  test('children that close after the question leave no mark, and undo knows theirs', async () => {
    open([
      { id: 1 },
      { id: 2, folded: true, seps: [{ name: 'S', box: false }] },
      { id: 3, parentId: 2, invisible: true },
      { id: 4, parentId: 2, invisible: true },
      { id: 5 },
    ])
    Tabs.setSeps(tab(3), [{ name: 'K', box: true }])
    Tabs.setSepEnd(tab(4), 1)
    close(2)
    await flush()
    Popups.finishConfirmation(true)
    await flush()
    expect([...(browser.tabs.remove as any).mock.calls[0][0]].sort()).toStrictEqual([3, 4])
    for (const id of [3, 4]) close(id)
    expect(tree()).toStrictEqual(['1', '5'])
    expect(marks()).toStrictEqual(['5<S'])
    expect(Tabs.removedTabs.find(r => r.id === 3)?.seps).toStrictEqual([{ name: 'K', box: true }])
    expect(Tabs.removedTabs.find(r => r.id === 4)?.sepEnd).toBe(1)
  })

  test('with auto-grouping the children still take the place of the closed parent', () => {
    Settings.state.autoGroupOnClose = true
    Settings.state.autoGroupOnCloseMouseOnly = false
    open([
      { id: 1 },
      { id: 2, seps: [{ name: 'S', box: false }] },
      { id: 3, parentId: 2 },
      { id: 4, parentId: 2 },
      { id: 5 },
      { id: 6, seps: [{ name: 'T', box: false }] },
    ])
    close(2)
    expect(tree()).toStrictEqual(['1', '3', '4', '5', '6'])
    expect(marks()).toStrictEqual(['3<S', '6<T'])
  })

  // the browser pins each tab in turn: it moves it to the end of the pinned tabs, then reports it
  function pinLikeTheBrowser() {
    ;(browser.tabs as any).update = vi.fn(async (id: ID, props: { pinned?: boolean }) => {
      await Promise.resolve()
      if (props.pinned === undefined) return {}
      const from = tab(id).index
      const pinned = Tabs.list.filter(t => t.pinned).length
      const to = props.pinned ? pinned : pinned - 1
      if (from !== to) handlers.onMoved(id, { windowId: 10, fromIndex: from, toIndex: to })
      const info = { id, windowId: 10, pinned: props.pinned, index: to }
      handlers.onUpdated(id, { pinned: props.pinned }, info)
      return {}
    })
  }

  test('a container keeps its frame where it is when the browser refuses the pin', async () => {
    Settings.state.pinnedTabsList = true
    open([{ id: 1, pinned: true }, { id: 2 }, { id: 3 }, { id: 4 }])
    Tabs.setSeps(tab(2), [{ name: 'Box', box: true }])
    Tabs.setSepEnd(tab(3), 1)
    ;(browser.tabs as any).update = vi.fn(() => Promise.reject(new Error('no')))
    Tabs.pinTabs([2, 3])
    await flush()
    expect(marks()).toStrictEqual(['2{Box', '3}'])
  })

  test('a container unpinned whole from the menu keeps its frame in the panel', async () => {
    Settings.state.pinnedTabsList = true
    open([
      { id: 1, pinned: true },
      { id: 2, pinned: true },
      { id: 3, pinned: true },
      { id: 4, pinned: true },
      { id: 5 },
    ])
    Tabs.setSeps(tab(2), [{ name: 'Box', box: true }])
    Tabs.setSepEnd(tab(3), 1)
    pinLikeTheBrowser()
    Tabs.unpinTabs([2, 3])
    await flush()
    await vi.advanceTimersByTimeAsync(500)
    expect(Tabs.list.filter(t => !t.pinned).map(t => t.id)).toStrictEqual([2, 3, 5])
    expect(marks()).toStrictEqual(['2{Box', '3}'])
  })

  test('a container pinned whole from the menu keeps its frame in the pinned list', async () => {
    Settings.state.pinnedTabsList = true
    open([{ id: 1, pinned: true }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }])
    Tabs.setSeps(tab(3), [{ name: 'Box', box: true }])
    Tabs.setSepEnd(tab(4), 1)
    pinLikeTheBrowser()
    Tabs.pinTabs([3, 4])
    await flush()
    expect(Tabs.list.map(t => t.id)).toStrictEqual([1, 3, 4, 2, 5])
    expect(marks()).toStrictEqual(['3{Box', '4}'])
  })

  test('a container pinned whole keeps its frame; the one around it stays with its other tabs', async () => {
    Settings.state.pinnedTabsList = true
    open([{ id: 1, pinned: true }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }])
    Tabs.setSeps(tab(2), [{ name: 'Out', box: true }])
    Tabs.setSeps(tab(3), [{ name: 'In', box: true }])
    Tabs.setSepEnd(tab(4), 1)
    Tabs.setSepEnd(tab(5), 1)
    pinLikeTheBrowser()
    Tabs.pinTabs([3, 4])
    await flush()
    expect(Tabs.list.map(t => t.id)).toStrictEqual([1, 3, 4, 2, 5])
    expect(marks()).toStrictEqual(['3{In', '4}', '2{Out', '5}'])
    // part of a container pinned leaves it to the tabs that stay
    Tabs.pinTabs([2])
    await flush()
    expect(marks()).toStrictEqual(['3{In', '4}', '5{Out}'])
  })

  test('a plain separator pinned or unpinned whole from the menu keeps its line', async () => {
    Settings.state.pinnedTabsList = true
    open([{ id: 1, pinned: true }, { id: 2 }, { id: 3 }, { id: 4, seps: [{ name: 'Next' }] }])
    Tabs.setSeps(tab(2), [{ name: 'Line', box: false }])
    pinLikeTheBrowser()
    // Line holds 2 and 3, up to the next separator
    Tabs.pinTabs([2, 3])
    await flush()
    expect(Tabs.list.map(t => t.id)).toStrictEqual([1, 2, 3, 4])
    expect([2, 3].map(id => tab(id).pinned)).toStrictEqual([true, true])
    expect(marks()).toStrictEqual(['2<Line', '4<Next'])
    Tabs.unpinTabs([2, 3])
    await flush()
    await vi.advanceTimersByTimeAsync(500)
    expect([2, 3].map(id => tab(id).pinned)).toStrictEqual([false, false])
    expect(marks().filter(m => m.startsWith('2'))).toStrictEqual(['2<Line'])
  })

  test('a tab that comes back active into a folded container opens it', async () => {
    open([{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }])
    Tabs.setSeps(tab(2), [{ name: 'Box', box: true, folded: true }])
    Tabs.setSepEnd(tab(3), 1)
    close(2)
    expect(tab(3).seps).toStrictEqual([{ name: 'Box', box: true, folded: true }])
    await reopen(2, 20, 1, false, true)
    expect(marks()).toStrictEqual(['20{Box', '3}'])
    expect(tab(20).seps?.[0].folded).toBeFalsy()
  })

  test('a duplicate of the last tab of a container lands in it', async () => {
    open([{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }])
    Tabs.setSeps(tab(2), [{ name: 'Box', box: true }])
    Tabs.setSepEnd(tab(3), 1)
    let next = 30
    ;(browser.tabs as any).duplicate = vi.fn(async (id: ID, opts: { index: number }) => {
      const dup = { id: next++, windowId: 10, index: opts.index, title: `t${id}`, active: false }
      handlers.onCreated({
        ...dup,
        url: `https://a.example/${id}`,
        pinned: false,
        discarded: false,
      })
      return dup
    })
    await Tabs.duplicateTabs([3])
    await flush()
    expect(tree()).toStrictEqual(['1', '2', '3', '30', '4'])
    expect(marks()).toStrictEqual(['2{Box', '30}'])
    // one in its middle stays in it as it did
    await Tabs.duplicateTabs([2])
    await flush()
    expect(tree()).toStrictEqual(['1', '2', '31', '3', '30', '4'])
    expect(marks()).toStrictEqual(['2{Box', '30}'])
  })

  test('a reopened section head takes back its rows, with their container', async () => {
    Settings.state.pinnedTabsList = true
    // sections also exist when links from a pinned tab do not open as its children
    Settings.state.pinnedChildTabs = false
    open([
      { id: 1, pinned: true },
      { id: 2, pinned: true },
      { id: 3, parentId: 1 },
      { id: 4, parentId: 1 },
      { id: 5, parentId: 1 },
      { id: 6 },
    ])
    Tabs.setSeps(tab(3), [{ name: 'In', box: true }])
    Tabs.setSepEnd(tab(4), 1)
    close(1)
    expect(tree()).toStrictEqual(['2', '3', '4', '5', '6'])
    expect(marks()).toStrictEqual(['3{In', '4}'])
    // 5 went under the pinned 2 since: it stays there
    tab(5).parentId = 2
    Tabs.updateTabsTree()
    await reopen(1, 20, 0, true)
    expect(tree()).toStrictEqual(['20', '2', '3^20', '4^20', '5^2', '6'])
    expect(marks()).toStrictEqual(['3{In', '4}'])
  })

  test('a reopened parent takes back the container its children took', async () => {
    open([{ id: 1 }, { id: 2 }, { id: 3, parentId: 2 }, { id: 4, parentId: 2 }, { id: 5 }])
    Tabs.setSeps(tab(2), [{ name: 'In', box: true }])
    Tabs.setSepEnd(tab(2), 1)
    close(2)
    expect(marks()).toStrictEqual(['3{In', '4}'])
    await reopen(2, 20, 1)
    expect(tree()).toStrictEqual(['1', '20', '3^20', '4^20', '5'])
    expect(marks()).toStrictEqual(['20{In}'])
  })

  test('a reopened parent takes back every mark its children took', async () => {
    open([{ id: 1 }, { id: 2 }, { id: 3, parentId: 2 }, { id: 4, parentId: 2 }, { id: 5 }])
    // Box holds 1 and 2 with its branch; In holds 2 alone
    Tabs.setSeps(tab(1), [{ name: 'Box', box: true }])
    Tabs.setSeps(tab(2), [{ name: 'In', box: true }])
    Tabs.setSepEnd(tab(2), 2)
    // a separator of the children's own stays theirs
    Tabs.setSeps(tab(4), [{ name: 'Own', box: false }])
    close(2)
    expect(marks()).toStrictEqual(['1{Box', '3{In', '4<Own}}'])
    await reopen(2, 20, 1)
    expect(tree()).toStrictEqual(['1', '20', '3^20', '4^20', '5'])
    expect(marks()).toStrictEqual(['1{Box', '20{In}}', '4<Own'])
  })

  test('children that take the place of a closed parent take its marks', () => {
    open([{ id: 1 }, { id: 2 }, { id: 3, parentId: 2 }, { id: 4, parentId: 2 }, { id: 5 }])
    // Box holds 1 and 2 with its branch; In holds 2 alone
    Tabs.setSeps(tab(1), [{ name: 'Box', box: true }])
    Tabs.setSeps(tab(2), [{ name: 'In', box: true }])
    Tabs.setSepEnd(tab(2), 2)
    close(2)
    expect(Tabs.list.map(t => [t.id, t.parentId])).toStrictEqual([
      [1, -1],
      [3, -1],
      [4, -1],
      [5, -1],
    ])
    expect(marks()).toStrictEqual(['1{Box', '3{In', '4}}'])
  })

  test('tabs that close with their parent leave no mark on tabs that were never in their group', () => {
    open([
      { id: 1 },
      { id: 2, parentId: 1, seps: [{ name: 'S', box: false }] },
      { id: 3, parentId: 1 },
      { id: 4 },
    ])
    // Sidebery closes the branch: the parent's event comes first
    for (const id of [1, 2, 3]) tab(id).removing = true
    for (const id of [1, 2, 3]) close(id)
    expect(Tabs.list.map(t => t.id)).toStrictEqual([4])
    expect(marks()).toStrictEqual([])
    // undo still knows the separator of 2
    expect(Tabs.removedTabs.find(r => r.id === 2)?.seps).toStrictEqual([{ name: 'S', box: false }])
  })

  test('a tab the browser pins leaves no separator on the tabs it passed', () => {
    open([{ id: 1, pinned: true }, { id: 2 }, { id: 3 }, { id: 4 }])
    // 4 is alone under Mail
    Tabs.setSeps(tab(4), [{ name: 'Mail', box: false }])
    // the browser moves it to the end of the pinned tabs, then reports the pin
    handlers.onMoved(4, { windowId: 10, fromIndex: 3, toIndex: 1 })
    handlers.onUpdated(4, { pinned: true }, { id: 4, windowId: 10, pinned: true, index: 1 })
    expect(Tabs.list.map(t => t.id)).toStrictEqual([1, 4, 2, 3])
    expect(marks()).toStrictEqual([])
  })

  test('a separator stays with the rest of its group when the browser pins its first tab', () => {
    open([{ id: 1, pinned: true }, { id: 2 }, { id: 3 }, { id: 4 }])
    Tabs.setSeps(tab(3), [{ name: 'Mail', box: false }])
    handlers.onMoved(3, { windowId: 10, fromIndex: 2, toIndex: 1 })
    handlers.onUpdated(3, { pinned: true }, { id: 3, windowId: 10, pinned: true, index: 1 })
    expect(marks()).toStrictEqual(['4<Mail'])
  })

  test('a child that stays keeps the separator of one that closes with the parent', () => {
    open([
      { id: 1 },
      { id: 2, parentId: 1, seps: [{ name: 'S', box: false }] },
      { id: 3, parentId: 1 },
      { id: 4 },
    ])
    for (const id of [1, 2]) tab(id).removing = true
    for (const id of [1, 2]) close(id)
    expect(marks()).toStrictEqual(['3<S'])
  })
})
