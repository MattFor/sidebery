import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { DragType, DropType, ItemBoundsType, PanelType } from 'src/enums'
import * as D from 'src/defaults'
import * as DnD from 'src/services/drag-and-drop.fg'
import * as Tabs from 'src/services/tabs.fg'
import * as Sidebar from 'src/services/sidebar.fg'
import * as Settings from 'src/services/settings'
import * as Selection from 'src/services/selection.fg'
import * as Windows from 'src/services/windows.fg'
import type { Tab } from 'src/types'
import { addMTab, resetMTabs, setDefaultMTabPanel } from 'src/defaults/mocks.tabs.fg'
import { addMPanel, resetMSidebar } from 'src/defaults/mocks.sidebar.fg'

const POSITIONS = ['panel', 'top', 'left', 'right'] as const
const SIZE = 40
const NO_KEYS = { altKey: false, ctrlKey: false, shiftKey: false }

describe('getPinnedDropPos', () => {
  const rect = { left: 100, top: 50, width: SIZE, height: SIZE }

  test('horizontal: leading third before, middle inside, trailing third after', () => {
    expect(DnD.getPinnedDropPos(rect, 112, 0, false, true)).toBe('before')
    expect(DnD.getPinnedDropPos(rect, 113, 0, false, true)).toBe('inside')
    expect(DnD.getPinnedDropPos(rect, 126, 0, false, true)).toBe('inside')
    expect(DnD.getPinnedDropPos(rect, 127, 0, false, true)).toBe('after')
  })

  test('the edges follow the dndEdgeSize option, kept between 10 and 45 percent', () => {
    Settings.state.dndEdgeSize = 25
    expect(DnD.getPinnedDropPos(rect, 109, 0, false, true)).toBe('before')
    expect(DnD.getPinnedDropPos(rect, 110, 0, false, true)).toBe('inside')
    expect(DnD.getPinnedDropPos(rect, 129, 0, false, true)).toBe('inside')
    expect(DnD.getPinnedDropPos(rect, 130, 0, false, true)).toBe('after')
    Settings.state.dndEdgeSize = 80
    expect(DnD.getPinnedDropPos(rect, 117, 0, false, true)).toBe('before')
    expect(DnD.getPinnedDropPos(rect, 118, 0, false, true)).toBe('inside')
    expect(DnD.getPinnedDropPos(rect, 121, 0, false, true)).toBe('inside')
    expect(DnD.getPinnedDropPos(rect, 122, 0, false, true)).toBe('after')
    Settings.state.dndEdgeSize = 0
    expect(DnD.getPinnedDropPos(rect, 112, 0, false, true)).toBe('before')
    expect(DnD.getPinnedDropPos(rect, 113, 0, false, true)).toBe('inside')
    Settings.state.dndEdgeSize = 33
  })

  test('vertical reads the y axis', () => {
    expect(DnD.getPinnedDropPos(rect, 0, 59, true, true)).toBe('before')
    expect(DnD.getPinnedDropPos(rect, 0, 70, true, true)).toBe('inside')
    expect(DnD.getPinnedDropPos(rect, 0, 85, true, true)).toBe('after')
  })

  test('without nesting every point goes before', () => {
    expect(DnD.getPinnedDropPos(rect, 101, 0, false, false)).toBe('before')
    expect(DnD.getPinnedDropPos(rect, 120, 0, false, false)).toBe('before')
    expect(DnD.getPinnedDropPos(rect, 139, 0, false, false)).toBe('before')
  })
})

describe('Dropping tabs onto pinned tabs', () => {
  beforeEach(() => {
    Settings.resetSettings()
    Settings.state.tabsTree = true
    Settings.state.dndTabAct = false
    ;(browser as any).sessions = { setTabValue: vi.fn(() => Promise.resolve()) }
    ;(browser.tabs as any).update = vi.fn(() => Promise.resolve({}))
    ;(browser.tabs as any).move = vi.fn(() => Promise.resolve([]))
    ;(browser.tabs as any).hide = vi.fn(() => Promise.resolve())
    ;(browser.tabs as any).show = vi.fn(() => Promise.resolve())
  })

  afterEach(() => {
    DnD.reset()
    Tabs.cancelCachingTabsData()
    Tabs.cancelSavingTabData()
    Tabs.setPinned([])
    Tabs.reactive.pinnedIds = []
    resetMTabs()
    resetMSidebar()
    Selection.resetSelection()
    Settings.resetSettings()
  })

  // Pinned 1 and 2, normal 3, child 4 of pinned 1, dragged 5 (or `tabs`)
  function setup(
    position: (typeof POSITIONS)[number],
    tabs: Partial<Tab>[] = [
      { id: 1, pinned: true },
      { id: 2, pinned: true },
      { id: 3 },
      { id: 4, parentId: 1 },
      { id: 5 },
    ]
  ) {
    Settings.state.pinnedTabsPosition = position
    const panel = addMPanel({ type: PanelType.tabs, id: 'p1' })
    if (panel?.type !== PanelType.tabs) throw new Error('expected tabs panel')
    Sidebar.reactive.nav = [...Sidebar.nav]
    setDefaultMTabPanel('p1')
    Sidebar.setActivePanelId('p1')
    const [pin, pin2, , child, tab] = tabs.map(t => addMTab(t))
    Sidebar.recalcTabsPanels()
    Tabs.updateTabsTree()
    Sidebar.recalcVisibleTabs()
    return { panel, pin, pin2, child, tab }
  }

  // As the browser does: the pinned bar's own drop handler runs first, then the sidebar's
  function dropInBar(e: DragEvent) {
    DnD.onPinnedBarDrop()
    return DnD.onDrop(e)
  }

  // As tab.vue starts a drag: the tab, or the tabs it drags with it
  function dragTab(id: ID | ID[], x = 0) {
    const ids = [id].flat()
    const pinnedTabs = !!Tabs.byId[ids[0]]?.pinned
    DnD.start(
      {
        type: DragType.Tabs,
        items: ids.map(id => ({ id })),
        windowId: Windows.id,
        panelId: 'p1',
        pinnedTabs,
        x,
        y: 0,
      },
      DropType.Tabs
    )
  }

  // The event the sidebar gets over a pinned tab's drop layer, `at` 0..1 along the bar's axis
  function overTab(tabId: ID, at: number, vertical: boolean) {
    const el = document.createElement('div')
    el.setAttribute('data-dnd-type', 'tab')
    el.setAttribute('data-dnd-id', String(tabId))
    el.getBoundingClientRect = () => ({ left: 0, top: 0, width: SIZE, height: SIZE }) as DOMRect
    const pos = Math.round(SIZE * at)
    const e = { ...NO_KEYS, target: el, clientX: vertical ? 1 : pos, clientY: vertical ? pos : 1 }
    return e as unknown as DragEvent
  }

  test.each(POSITIONS)('%s: the middle nests the tab under the pinned tab', async position => {
    const { panel, pin, tab } = setup(position)
    const vertical = position === 'left' || position === 'right'
    dragTab(tab.id)

    const e = overTab(pin.id, 0.5, vertical)
    DnD.onDragEnter(e)
    DnD.onDragMove(e)
    expect(DnD.reactive.dstInPinned).toBe(true)
    expect(DnD.reactive.dstPin).toBe(false)
    expect(DnD.reactive.dstParentId).toBe(pin.id)

    await dropInBar(e)

    expect(tab.pinned).toBe(false)
    expect(tab.parentId).toBe(pin.id)
    expect(tab.lvl).toBe(0)
    expect(tab.panelId).toBe('p1')
    // moveNewTabPin 'start': where tabs opened from a pinned tab go
    expect(Tabs.list.map(t => t.id)).toStrictEqual([1, 2, 5, 3, 4])
    expect(pin.isParent).toBe(true)
    expect(Tabs.getBranchLen(pin.id)).toBe(2)
    expect(panel.reactive.visibleTabIds).toStrictEqual([5, 3, 4])

    Tabs.foldTabsBranch(pin.id)
    expect(tab.invisible).toBe(true)
    expect(panel.reactive.visibleTabIds).toStrictEqual([3])
  })

  test.each(POSITIONS)('%s: the edges still pin before or after', async position => {
    const { pin, tab } = setup(position)
    const vertical = position === 'left' || position === 'right'
    dragTab(tab.id)

    const before = overTab(pin.id, 0.1, vertical)
    DnD.onDragEnter(before)
    DnD.onDragMove(before)
    expect(DnD.reactive.dstInPinned).toBe(false)
    expect(DnD.reactive.dstPin).toBe(true)
    expect(DnD.reactive.dstIndex).toBe(pin.index)

    const after = overTab(pin.id, 0.9, vertical)
    DnD.onDragMove(after)
    expect(DnD.reactive.dstPin).toBe(true)
    expect(DnD.reactive.dstIndex).toBe(pin.index + 1)

    await dropInBar(after)
    expect(tab.pinned).toBe(true)
    expect(Tabs.list.map(t => t.id)).toStrictEqual([1, 5, 2, 3, 4])
  })

  test('the vertical pinned list reads the y axis in the top bar', () => {
    Settings.state.pinnedTabsList = true
    const { pin, tab } = setup('top')
    dragTab(tab.id)
    const e = overTab(pin.id, 0.5, true)
    DnD.onDragEnter(e)
    expect(DnD.reactive.dstInPinned).toBe(true)
  })

  test('a pinned tab or auto-grouping never nests', () => {
    const { pin, tab } = setup('panel')
    dragTab(2)
    DnD.onDragEnter(overTab(pin.id, 0.5, false))
    expect(DnD.reactive.dstInPinned).toBe(false)
    expect(DnD.reactive.dstPin).toBe(true)

    DnD.reset()
    Settings.state.pinnedAutoGroup = true
    dragTab(tab.id)
    DnD.onDragEnter(overTab(pin.id, 0.5, false))
    expect(DnD.reactive.dstInPinned).toBe(false)
  })

  test('leaving the middle falls back to pinning before the tab', () => {
    const { pin, tab } = setup('panel')
    dragTab(tab.id)
    DnD.onDragEnter(overTab(pin.id, 0.5, false))
    expect(DnD.reactive.dstInPinned).toBe(true)

    // The gap between pinned tabs has no drop type
    DnD.onDragEnter({ target: document.createElement('div') } as unknown as DragEvent)
    expect(DnD.reactive.dstInPinned).toBe(false)
    expect(DnD.reactive.dstParentId).toBe(D.NOID)
    expect(DnD.reactive.dstIndex).toBe(pin.index)
  })

  test('dropping below a pinned tab child at the panel end moves the tab out', async () => {
    const { panel, child, tab } = setup('panel')
    // Children of pinned 1 last in the panel
    Tabs.list.splice(3, 1)
    Tabs.list.push(child)
    Tabs.updateTabsIndexes()
    tab.parentId = 1
    Tabs.updateTabsTree()
    Sidebar.recalcTabsPanels()
    Sidebar.recalcVisibleTabs()
    expect(Tabs.list.map(t => t.id)).toStrictEqual([1, 2, 3, 5, 4])

    const pointer = document.createElement('div')
    DnD.initPointer(pointer, 'p1')
    DnD.setActivePointer('p1')
    panel.scrollEl = { scrollTop: 0, offsetHeight: 1000 } as HTMLElement
    panel.topOffset = 0
    panel.leftOffset = 0
    panel.rightOffset = 300
    panel.bottomOffset = 1000
    panel.bounds = panel.tabs.map((t, i) => ({
      type: ItemBoundsType.Tab,
      id: t.id,
      index: t.index,
      in: true,
      lvl: 0,
      folded: false,
      parent: t.parentId,
      start: i * 30,
      top: i * 30 + 7,
      center: i * 30 + 15,
      bottom: i * 30 + 22,
      end: i * 30 + 30,
    }))

    dragTab(tab.id, 100)
    const e = { ...NO_KEYS, target: pointer, clientX: 100, clientY: 200 } as unknown as DragEvent
    DnD.onDragMove(e)
    expect(DnD.reactive.dstParentId).toBe(D.NOID)

    await DnD.onDrop(e)
    expect(tab.parentId).toBe(D.NOID)
    expect(Tabs.list.map(t => t.id)).toStrictEqual([1, 2, 3, 4, 5])
  })

  // Pinned tabs as a list with titles: a pinned tab's branch is drawn under it there
  describe.each(['panel', 'top'] as const)('%s list', position => {
    beforeEach(() => {
      Settings.state.pinnedTabsList = true
    })

    // As overTab, for a row drawn in the pinned bar
    function overBarRow(tabId: ID, at: number) {
      const e = overTab(tabId, at, true)
      const bar = document.createElement('div')
      bar.className = 'PinnedTabsBar'
      bar.append(e.target as HTMLElement)
      return e
    }

    test('the branch leaves the panel list and is drawn under its pinned tab', async () => {
      const { panel, pin, tab } = setup(position)
      expect(panel.reactive.visibleTabIds).toStrictEqual([3, 5])
      expect(panel.reactive.pinnedBranches).toStrictEqual({ 1: [4] })

      dragTab(tab.id)
      const e = overTab(pin.id, 0.5, true)
      DnD.onDragEnter(e)
      await dropInBar(e)
      expect(tab.parentId).toBe(pin.id)
      expect(panel.reactive.pinnedBranches).toStrictEqual({ 1: [5, 4] })
      expect(panel.reactive.visibleTabIds).toStrictEqual([3])

      Tabs.foldTabsBranch(pin.id)
      expect(panel.reactive.pinnedBranches).toStrictEqual({})
      expect(panel.reactive.visibleTabIds).toStrictEqual([3])
    })

    test('the middle of a branch row nests the tab under that row', async () => {
      const { panel, child, tab } = setup(position)
      dragTab(tab.id)
      const e = overBarRow(child.id, 0.5)
      DnD.onDragEnter(e)
      DnD.onDragMove(e)
      expect(DnD.reactive.dstInPinned).toBe(true)
      expect(DnD.reactive.dstParentId).toBe(child.id)

      await dropInBar(e)
      expect(tab.parentId).toBe(child.id)
      expect(tab.lvl).toBe(1)
      expect(panel.reactive.pinnedBranches).toStrictEqual({ 1: [4, 5] })
    })

    test('a pinned tab dropped on the middle of a pinned tab becomes its child', async () => {
      const { panel, pin, pin2: dragged } = setup(position)
      dragTab(dragged.id)
      const e = overTab(pin.id, 0.5, true)
      DnD.onDragEnter(e)
      DnD.onDragMove(e)
      expect(DnD.reactive.dstInPinned).toBe(true)
      expect(DnD.reactive.dstPin).toBe(false)
      expect(DnD.reactive.dstParentId).toBe(pin.id)

      await dropInBar(e)
      expect(browser.tabs.update).toHaveBeenCalledWith(dragged.id, { pinned: false })
      expect(dragged.pinned).toBe(false)
      expect(dragged.parentId).toBe(pin.id)
      expect(pin.pinned).toBe(true)
      expect(Tabs.list.map(t => t.id)).toStrictEqual([1, 2, 3, 4, 5])
      expect(panel.reactive.pinnedBranches).toStrictEqual({ 1: [2, 4] })
      expect(panel.reactive.visibleTabIds).toStrictEqual([3, 5])

      Tabs.foldTabsBranch(pin.id)
      expect(dragged.invisible).toBe(true)
      expect(pin.reactive.branchLen).toBe(2)
    })

    test('a pinned tab nested under another takes its own branch along', async () => {
      const { panel, pin, pin2: dragged, tab } = setup(position)
      tab.parentId = dragged.id
      Tabs.updateTabsTree()
      Sidebar.recalcVisibleTabs()
      expect(panel.reactive.pinnedBranches).toStrictEqual({ 1: [4], 2: [5] })

      dragTab(dragged.id)
      const e = overTab(pin.id, 0.5, true)
      DnD.onDragEnter(e)
      await dropInBar(e)
      expect(dragged.pinned).toBe(false)
      expect(dragged.parentId).toBe(pin.id)
      expect(tab.parentId).toBe(dragged.id)
      expect(tab.lvl).toBe(1)
      expect(Tabs.list.map(t => t.id)).toStrictEqual([1, 2, 5, 3, 4])
      expect(panel.reactive.pinnedBranches).toStrictEqual({ 1: [2, 5, 4] })
      expect(panel.reactive.visibleTabIds).toStrictEqual([3])
    })

    test('the edge of a pinned tab still only reorders a dragged pinned tab', async () => {
      const { pin, pin2: dragged } = setup(position)
      dragTab(dragged.id)
      const e = overTab(pin.id, 0.1, true)
      DnD.onDragEnter(e)
      DnD.onDragMove(e)
      expect(DnD.reactive.dstInPinned).toBe(false)
      expect(DnD.reactive.dstPin).toBe(true)

      await dropInBar(e)
      expect(dragged.pinned).toBe(true)
      expect(dragged.parentId).toBe(D.NOID)
      expect(Tabs.list.map(t => t.id)).toStrictEqual([2, 1, 3, 4, 5])
    })

    test('a pinned tab dropped on a row of its own branch stays as it is', async () => {
      const { pin, child } = setup(position)
      dragTab(pin.id)
      const e = overBarRow(child.id, 0.5)
      DnD.onDragEnter(e)
      DnD.onDragMove(e)
      await dropInBar(e)
      expect(pin.pinned).toBe(true)
      expect(pin.parentId).toBe(D.NOID)
      expect(child.parentId).toBe(pin.id)
      expect(Tabs.list.map(t => t.id)).toStrictEqual([1, 2, 3, 4, 5])
    })

    test('the edge of a branch row puts the tab beside it', async () => {
      const { panel, pin, child, tab } = setup(position)
      dragTab(tab.id)
      const e = overBarRow(child.id, 0.1)
      DnD.onDragEnter(e)
      DnD.onDragMove(e)
      expect(DnD.reactive.dstInPinned).toBe(false)
      expect(DnD.reactive.dstPin).toBe(false)
      expect(DnD.reactive.dstBarRowId).toBe(child.id)
      expect(DnD.reactive.dstBarEdge).toBe('before')

      await dropInBar(e)
      expect(tab.pinned).toBe(false)
      expect(tab.parentId).toBe(pin.id)
      expect(Tabs.list.map(t => t.id)).toStrictEqual([1, 2, 3, 5, 4])
      expect(panel.reactive.pinnedBranches).toStrictEqual({ 1: [5, 4] })
      expect(panel.reactive.visibleTabIds).toStrictEqual([3])
    })

    // Pinned 1, 2, 3; pinned 1's branch: 4 with child 5, then 6; plain 7
    const BRANCH = [
      { id: 1, pinned: true },
      { id: 2, pinned: true },
      { id: 3, pinned: true },
      { id: 4, parentId: 1 },
      { id: 5, parentId: 4 },
      { id: 6, parentId: 1 },
      { id: 7 },
    ]

    test('a grandchild dropped on the edge of a branch row is un-nested right there', async () => {
      const { panel } = setup(position, BRANCH)
      expect(panel.reactive.pinnedBranches).toStrictEqual({ 1: [4, 5, 6] })
      dragTab(5)
      const e = overBarRow(6, 0.9)
      DnD.onDragEnter(e)
      DnD.onDragMove(e)
      expect(DnD.reactive.dstBarEdge).toBe('after')

      await dropInBar(e)
      const grand = Tabs.byId[5] as Tab
      expect(grand.pinned).toBe(false)
      expect(browser.tabs.update).not.toHaveBeenCalledWith(
        5,
        expect.objectContaining({ pinned: true })
      )
      expect(grand.parentId).toBe(1)
      expect(grand.lvl).toBe(0)
      expect(Tabs.list.map(t => t.id)).toStrictEqual([1, 2, 3, 4, 6, 5, 7])
      expect(browser.tabs.move).toHaveBeenCalledWith([5], { windowId: Windows.id, index: 5 })
      expect(panel.reactive.pinnedBranches).toStrictEqual({ 1: [4, 6, 5] })
    })

    test.each([
      [0.1, [1, 6, 2, 3, 4, 5, 7], 1],
      [0.9, [1, 2, 6, 3, 4, 5, 7], 2],
    ])(
      'a branch row dropped at %s of a pinned tab is pinned right there',
      async (at, order, index) => {
        const { panel } = setup(position, BRANCH)
        dragTab(6)
        const e = overTab(2, at, true)
        DnD.onDragEnter(e)
        DnD.onDragMove(e)

        await dropInBar(e)
        const tab = Tabs.byId[6] as Tab
        expect(tab.pinned).toBe(true)
        expect(tab.parentId).toBe(D.NOID)
        expect(Tabs.list.map(t => t.id)).toStrictEqual(order)
        expect(browser.tabs.move).toHaveBeenCalledWith([6], { windowId: Windows.id, index })
        expect(panel.reactive.pinnedBranches).toStrictEqual({ 1: [4, 5] })
      }
    )

    test('a folded branch dropped on a pinned edge pins its root only and stays folded', async () => {
      const { panel } = setup(position, [...BRANCH, { id: 8, parentId: 7 }, { id: 9, parentId: 8 }])
      Tabs.foldTabsBranch(7)
      // tab.vue drags a parent with its branch
      dragTab([7, 8, 9])
      const e = overTab(3, 0.9, true)
      DnD.onDragEnter(e)
      DnD.onDragMove(e)

      await dropInBar(e)
      const [root, child, grand] = [7, 8, 9].map(id => Tabs.byId[id] as Tab)
      expect(root.pinned).toBe(true)
      expect(child.pinned).toBe(false)
      expect(browser.tabs.update).not.toHaveBeenCalledWith(
        8,
        expect.objectContaining({ pinned: true })
      )
      expect(child.parentId).toBe(7)
      expect(grand.parentId).toBe(8)
      expect([child.lvl, grand.lvl]).toStrictEqual([0, 1])
      expect(root.folded).toBe(true)
      expect(root.reactive.branchLen).toBe(2)
      expect(child.invisible && grand.invisible).toBe(true)
      expect(Tabs.list.map(t => t.id)).toStrictEqual([1, 2, 3, 7, 4, 5, 6, 8, 9])
      expect(panel.reactive.pinnedBranches).toStrictEqual({ 1: [4, 5, 6] })

      Tabs.expTabsBranch(7)
      expect(panel.reactive.pinnedBranches).toStrictEqual({ 1: [4, 5, 6], 7: [8, 9] })
    })

    test('a selection with a pinned tab takes its branch along when it unpins', async () => {
      const { panel } = setup(position, BRANCH)
      dragTab([1, 7])
      const e = overTab(2, 0.5, true)
      DnD.onDragEnter(e)
      DnD.onDragMove(e)
      expect(DnD.reactive.dstInPinned).toBe(true)

      await dropInBar(e)
      const [pin, kid, grand, kid2, plain] = [1, 4, 5, 6, 7].map(id => Tabs.byId[id] as Tab)
      expect(pin.pinned).toBe(false)
      expect(pin.parentId).toBe(2)
      expect([kid.parentId, grand.parentId, kid2.parentId]).toStrictEqual([1, 4, 1])
      expect([kid.lvl, grand.lvl, kid2.lvl]).toStrictEqual([1, 2, 1])
      expect(plain.parentId).toBe(2)
      expect(Tabs.list.map(t => t.id)).toStrictEqual([2, 3, 1, 4, 5, 6, 7])
      expect(panel.reactive.pinnedBranches).toStrictEqual({ 2: [1, 4, 5, 6, 7] })
    })

    describe('containers', () => {
      // Pinned 1 2 3 4 5; the container holds 2 and 3; 6 7 8 in 1's section; 9 in the panel
      const BOX = [
        { id: 1, pinned: true },
        { id: 2, pinned: true, seps: [{ name: 'Box', box: true }] },
        { id: 3, pinned: true, sepEnd: 1 },
        { id: 4, pinned: true },
        { id: 5, pinned: true },
        { id: 6, parentId: 1 },
        { id: 7, parentId: 1, seps: [{ name: 'In', box: true }] },
        { id: 8, parentId: 1, sepEnd: 1 },
        { id: 9 },
      ]
      // Every mark: `<` a head, `>` an end
      const marks = () =>
        Tabs.list
          .filter(t => t.seps || t.sepEnd)
          .map(t => {
            const heads = (t.seps ?? []).map(h => '<' + h.name).join('')
            return `${t.id}${heads}${'>'.repeat(t.sepEnd ?? 0)}`
          })
      // The event over a separator row of the bar: the row of a tab's head `at`; with `y`, a
      // point that far down its 20 px
      const overSepRow = (tabId: ID, at = 0, y?: number) => {
        const row = document.createElement('div')
        row.setAttribute('data-dnd-type', 'separator')
        row.setAttribute('data-dnd-id', String(tabId))
        row.setAttribute('data-dnd-sep', String(at))
        if (y !== undefined) {
          row.getBoundingClientRect = () =>
            ({ left: 0, top: 0, width: SIZE, height: 20 }) as DOMRect
        }
        const bar = document.createElement('div')
        bar.className = 'PinnedTabsBar'
        bar.append(row)
        return { ...NO_KEYS, target: row, clientX: 1, clientY: y ?? 1 } as unknown as DragEvent
      }
      // The event over a separator row of the panel, `y` px down its 20 px
      const overPanelSep = (tabId: ID, at: number, y: number) => {
        overPanel(0)
        const slot = Sidebar.panelsById.p1?.bounds?.find(b => b.id === tabId)
        const top = (slot?.start ?? 0) + 20 * at
        const row = document.createElement('div')
        row.setAttribute('data-dnd-type', 'separator')
        row.setAttribute('data-dnd-id', String(tabId))
        row.setAttribute('data-dnd-sep', String(at))
        Object.defineProperty(row, 'offsetTop', { value: top })
        Object.defineProperty(row, 'offsetHeight', { value: 20 })
        row.getBoundingClientRect = () => ({ left: 0, top, width: 300, height: 20 }) as DOMRect
        const e = { ...NO_KEYS, target: row, clientX: 100, clientY: top + y, panel: true }
        return e as unknown as DragEvent
      }
      const drop = async (id: ID | ID[], e: DragEvent) => {
        dragTab(id)
        if (e.target === panelPointer || (e as { panel?: boolean }).panel) {
          // in the panel the sidebar alone takes the drop
          DnD.onDragMove(e)
          return DnD.onDrop(e)
        }
        DnD.onDragEnter(e)
        DnD.onDragMove(e)
        await dropInBar(e)
      }
      // The panel list as calcTabsBounds measures it: tabs 30 px high, under 20 px per head row
      let panelPointer: HTMLElement | undefined
      const overPanel = (y: number) => {
        const panel = Sidebar.panelsById.p1
        if (panel?.type !== PanelType.tabs) throw new Error('expected tabs panel')
        panelPointer = document.createElement('div')
        DnD.initPointer(panelPointer, 'p1')
        DnD.setActivePointer('p1')
        panel.scrollEl = { scrollTop: 0, offsetHeight: 1000 } as HTMLElement
        panel.topOffset = 0
        panel.leftOffset = 0
        panel.rightOffset = 300
        panel.bottomOffset = 1000
        let at = 0
        panel.bounds = panel.reactive.visibleTabIds.map(id => {
          const t = Tabs.byId[id] as Tab
          const start = at
          at += 20 * (t.seps?.length ?? 0)
          const row = at
          at += 30
          const b = { start, top: row + 10, center: row + 15, bottom: row + 20, end: row + 30 }
          const tab = { type: ItemBoundsType.Tab, id, index: t.index, in: true, lvl: t.lvl }
          return { ...tab, folded: !!t.folded, parent: t.parentId, ...b, row }
        })
        return {
          ...NO_KEYS,
          target: panelPointer,
          clientX: 100,
          clientY: y,
        } as unknown as DragEvent
      }
      const overPanelEnd = () => overPanel(990)

      test("a pinned tab dropped at a container's bottom edge ends it there", async () => {
        setup(position, BOX)
        dragTab(5)
        const e = overTab(3, 0.9, true)
        DnD.onDragEnter(e)
        DnD.onDragMove(e)
        expect(DnD.reactive.dstEndId).toBe(3)
        await dropInBar(e)
        expect(Tabs.list.filter(t => t.pinned).map(t => t.id)).toStrictEqual([1, 2, 3, 5, 4])
        expect(marks()).toStrictEqual(['2<Box', '5>', '7<In', '8>'])
      })

      test("the next tab's top edge is outside the container", async () => {
        setup(position, BOX)
        await drop(5, overTab(4, 0.1, true))
        expect(Tabs.list.filter(t => t.pinned).map(t => t.id)).toStrictEqual([1, 2, 3, 5, 4])
        expect(marks()).toStrictEqual(['2<Box', '3>', '7<In', '8>'])
      })

      test('the last tab dragged out under itself leaves the container', async () => {
        setup(position, BOX)
        await drop(3, overTab(4, 0.1, true))
        expect(Tabs.list.filter(t => t.pinned).map(t => t.id)).toStrictEqual([1, 2, 3, 4, 5])
        expect(marks()).toStrictEqual(['2<Box>', '7<In', '8>'])
      })

      test('a tab dropped on the top edge of a container head goes first in it', async () => {
        setup(position, BOX)
        await drop(5, overTab(2, 0.1, true))
        expect(Tabs.list.filter(t => t.pinned).map(t => t.id)).toStrictEqual([1, 5, 2, 3, 4])
        expect(marks()).toStrictEqual(['5<Box', '3>', '7<In', '8>'])
      })

      test('in the panel the top edge of a group first tab puts the tab first in it', async () => {
        // panel 6, then Box over 7 and 8, then 9; 7 has a child 10
        const PANEL = [
          { id: 1, pinned: true },
          { id: 6 },
          { id: 7, seps: [{ name: 'Box', box: true }] },
          { id: 10, parentId: 7 },
          { id: 8, sepEnd: 1 },
          { id: 9 },
        ]
        setup(position, PANEL)
        // rows: 6 at 0..30, Box's head 30..50, 7 at 50..80, 10 at 80..110, 8, 9
        await drop(9, overPanel(52))
        expect(Tabs.list.map(t => t.id)).toStrictEqual([1, 6, 9, 7, 10, 8])
        expect(Tabs.byId[9]?.parentId).toBe(D.NOID)
        expect(marks()).toStrictEqual(['9<Box', '8>'])
      })

      test('in the panel the bottom edge of the row above a group still drops before it', async () => {
        setup(position, [
          { id: 1, pinned: true },
          { id: 6 },
          { id: 7, seps: [{ name: 'Box', box: true }] },
          { id: 8, sepEnd: 1 },
          { id: 9 },
        ])
        await drop(9, overPanel(26))
        expect(Tabs.list.map(t => t.id)).toStrictEqual([1, 6, 9, 7, 8])
        expect(marks()).toStrictEqual(['7<Box', '8>'])
      })

      test("a panel tab dropped at the bottom edge of a section's container ends it", async () => {
        const { panel } = setup(position, BOX)
        expect(panel.reactive.pinnedBranches).toStrictEqual({ 1: [6, 7, 8] })
        await drop(9, overBarRow(8, 0.9))
        expect(Tabs.byId[9]?.parentId).toBe(1)
        expect(Tabs.byId[9]?.pinned).toBe(false)
        expect(panel.reactive.pinnedBranches).toStrictEqual({ 1: [6, 7, 8, 9] })
        expect(marks()).toStrictEqual(['2<Box', '3>', '7<In', '9>'])
      })

      test("a drop on a section's separator row puts the tab first in its container", async () => {
        const { panel } = setup(position, BOX)
        await drop(9, overSepRow(7))
        expect(Tabs.byId[9]?.pinned).toBe(false)
        expect(panel.reactive.pinnedBranches).toStrictEqual({ 1: [6, 9, 7, 8] })
        expect(marks()).toStrictEqual(['2<Box', '3>', '9<In', '8>'])
      })

      test('the top edge of a head row in the bar drops before that head', async () => {
        // Out and In start on 1, first in the pinned list
        const OUT = [
          { name: 'Out', box: true },
          { name: 'In', box: true },
        ]
        const { panel } = setup(position, [
          { id: 1, pinned: true, seps: OUT },
          { id: 2, pinned: true, sepEnd: 2 },
          { id: 3, pinned: true },
          { id: 6, parentId: 3, seps: [{ name: 'Low', box: true }], sepEnd: 1 },
          { id: 9 },
          { id: 10 },
        ])
        await drop(9, overSepRow(1, 0, 2))
        expect(Tabs.list.map(t => t.id)).toStrictEqual([9, 1, 2, 3, 6, 10])
        expect(marks()).toStrictEqual(['1<Out<In', '2>>', '6<Low>'])
        // the top edge of In's row: first in Out, before In
        await drop(10, overSepRow(1, 1, 2))
        expect(Tabs.list.map(t => t.id)).toStrictEqual([9, 10, 1, 2, 3, 6])
        expect(marks()).toStrictEqual(['10<Out', '1<In', '2>>', '6<Low>'])
        // a section row's head: the tab goes before it in the section, outside the container
        await drop(9, overSepRow(6, 0, 2))
        expect(Tabs.byId[9]?.pinned).toBe(false)
        expect(panel.reactive.pinnedBranches).toStrictEqual({ 3: [9, 6] })
        expect(marks()).toStrictEqual(['10<Out', '1<In', '2>>', '6<Low>'])
        // lower in the row it still goes first in the group
        await drop(10, overSepRow(1, 0, 12))
        expect(marks()).toStrictEqual(['10<Out<In', '2>>', '6<Low>'])
      })

      test('a group dropped into a group inside it changes nothing', async () => {
        // Out holds 7 to 9, In holds 8
        setup(position, [
          { id: 1, pinned: true },
          { id: 7, seps: [{ name: 'Out', box: true }] },
          { id: 8, seps: [{ name: 'In', box: true }], sepEnd: 1 },
          { id: 9, sepEnd: 1 },
          { id: 10 },
        ])
        const was = marks()
        await drop([7, 8, 9], overPanelSep(8, 0, 12))
        expect(Tabs.list.map(t => t.id)).toStrictEqual([1, 7, 8, 9, 10])
        expect(marks()).toStrictEqual(was)
        // nor at the end of that inner group: 8's lower edge
        await drop([7, 8, 9], overPanel(97))
        expect(Tabs.list.map(t => t.id)).toStrictEqual([1, 7, 8, 9, 10])
        expect(marks()).toStrictEqual(was)
      })

      test('a tab dragged with the first tab of a container onto its head goes first in it', async () => {
        setup(position, [
          { id: 1, pinned: true },
          { id: 7 },
          { id: 8, seps: [{ name: 'Box', box: true }] },
          { id: 9, sepEnd: 1 },
          { id: 10 },
        ])
        await drop([7, 8], overPanelSep(8, 0, 12))
        expect(Tabs.list.map(t => t.id)).toStrictEqual([1, 7, 8, 9, 10])
        expect(marks()).toStrictEqual(['7<Box', '9>'])
      })

      test('a tab dragged with the last tab of a container onto its lower edge goes last in it', async () => {
        setup(position, [
          { id: 1, pinned: true },
          { id: 7 },
          { id: 8, seps: [{ name: 'Box', box: true }] },
          { id: 9, sepEnd: 1 },
          { id: 10 },
        ])
        await drop([9, 10], overPanel(107))
        expect(Tabs.list.map(t => t.id)).toStrictEqual([1, 7, 8, 9, 10])
        expect(marks()).toStrictEqual(['8<Box', '10>'])
      })

      test('in the panel the top edge of a head row drops before that head', async () => {
        // Out and In start on 7, first in the panel
        const OUT = [
          { name: 'Out', box: true },
          { name: 'In', box: true },
        ]
        setup(position, [
          { id: 1, pinned: true },
          { id: 7, seps: OUT },
          { id: 8, sepEnd: 2 },
          { id: 9 },
          { id: 10 },
        ])
        await drop(9, overPanelSep(7, 0, 2))
        expect(Tabs.list.map(t => t.id)).toStrictEqual([1, 9, 7, 8, 10])
        expect(marks()).toStrictEqual(['7<Out<In', '8>>'])
        await drop(10, overPanelSep(7, 1, 2))
        expect(Tabs.list.map(t => t.id)).toStrictEqual([1, 9, 10, 7, 8])
        expect(marks()).toStrictEqual(['10<Out', '7<In', '8>>'])
        // lower in the row it still goes first in the group
        await drop(9, overPanelSep(10, 0, 12))
        expect(Tabs.list.map(t => t.id)).toStrictEqual([1, 9, 10, 7, 8])
        expect(marks()).toStrictEqual(['9<Out', '7<In', '8>>'])
      })

      test('a drop on the row of a folded group leaves it folded', async () => {
        setup(position, [
          { id: 1, pinned: true },
          { id: 2, pinned: true, seps: [{ name: 'Dev', box: false, folded: true }] },
          { id: 3, pinned: true },
          { id: 4, pinned: true, seps: [{ name: 'Box', box: true, folded: true }], sepEnd: 1 },
          { id: 5 },
        ])
        await drop(1, overSepRow(2))
        expect(Tabs.byId[1]?.seps).toStrictEqual([{ name: 'Dev', box: false, folded: true }])
        await drop(5, overSepRow(4))
        expect(Tabs.byId[5]?.seps).toStrictEqual([{ name: 'Box', box: true, folded: true }])
      })

      // Pinned 1 2 3 4 5: Box holds 2 and 3, Low holds 5
      const TWO = [
        { id: 1, pinned: true },
        { id: 2, pinned: true, seps: [{ name: 'Box', box: true }] },
        { id: 3, pinned: true, sepEnd: 1 },
        { id: 4, pinned: true },
        { id: 5, pinned: true, seps: [{ name: 'Low', box: true }], sepEnd: 1 },
        { id: 6 },
      ]

      test("a whole container dropped on another one's separator row goes into it", async () => {
        setup(position, TWO)
        await drop([2, 3], overSepRow(5))
        expect(Tabs.list.filter(t => t.pinned).map(t => t.id)).toStrictEqual([1, 4, 2, 3, 5])
        // Box keeps its name and its tabs, first in Low
        expect(marks()).toStrictEqual(['2<Low<Box', '3>', '5>'])
      })

      test("a whole container dropped at another one's bottom edge goes into it", async () => {
        setup(position, TWO)
        await drop([2, 3], overTab(5, 0.9, true))
        expect(Tabs.list.filter(t => t.pinned).map(t => t.id)).toStrictEqual([1, 4, 5, 2, 3])
        expect(marks()).toStrictEqual(['5<Low', '2<Box', '3>>'])
      })

      test('a whole container dropped among the tabs outside keeps its marks', async () => {
        setup(position, TWO)
        await drop([2, 3], overTab(1, 0.1, true))
        expect(Tabs.list.filter(t => t.pinned).map(t => t.id)).toStrictEqual([2, 3, 1, 4, 5])
        expect(marks()).toStrictEqual(['2<Box', '3>', '5<Low>'])
      })

      test('a whole container unpinned into a section keeps its frame there', async () => {
        setup(position, TWO)
        // onto the middle of 4: its section
        await drop([2, 3], overTab(4, 0.5, true))
        expect([2, 3].map(id => Tabs.byId[id]?.pinned)).toStrictEqual([false, false])
        expect([2, 3].map(id => Tabs.byId[id]?.parentId)).toStrictEqual([4, 4])
        expect(marks()).toStrictEqual(['5<Low>', '2<Box', '3>'])
      })

      test('a whole container or plain separator dropped into the panel keeps its frame or line', async () => {
        setup(position, [
          { id: 1, pinned: true, seps: [{ name: 'Dev', box: false }] },
          { id: 2, pinned: true, seps: [{ name: 'Box', box: true }] },
          { id: 3, pinned: true, sepEnd: 1 },
          { id: 4, pinned: true },
          { id: 6 },
        ])
        // the bottom edge of the panel's last tab
        await drop([2, 3], overPanelEnd())
        expect([2, 3].map(id => Tabs.byId[id]?.pinned)).toStrictEqual([false, false])
        expect(marks()).toStrictEqual(['1<Dev', '2<Box', '3>'])
        // Dev's group is 1 and 4 now: both go, and its line goes with them
        await drop([1, 4], overPanelEnd())
        expect([1, 4].map(id => Tabs.byId[id]?.pinned)).toStrictEqual([false, false])
        expect(marks()).toStrictEqual(['2<Box', '3>', '1<Dev'])
      })

      test('a plain separator whose tabs do not all move keeps its line in its place', async () => {
        setup(position, [
          { id: 1, pinned: true, seps: [{ name: 'Dev', box: false }] },
          { id: 2, pinned: true },
          { id: 3, pinned: true },
          { id: 6 },
        ])
        await drop([1, 2], overPanelEnd())
        expect([1, 2].map(id => Tabs.byId[id]?.pinned)).toStrictEqual([false, false])
        expect(marks()).toStrictEqual(['3<Dev'])
      })

      test('the row of an inner head puts the tab in the inner container only', async () => {
        setup(position, [
          { id: 1, pinned: true },
          {
            id: 2,
            pinned: true,
            seps: [
              { name: 'Out', box: true },
              { name: 'In', box: true },
            ],
          },
          { id: 3, pinned: true, sepEnd: 2 },
          { id: 4, pinned: true },
          { id: 5 },
        ])
        // on the row of In: first in In, and so in Out
        await drop(4, overSepRow(2, 1))
        expect(Tabs.list.filter(t => t.pinned).map(t => t.id)).toStrictEqual([1, 4, 2, 3])
        expect(marks()).toStrictEqual(['4<Out<In', '3>>'])
        // on the row of Out: first in Out, above In
        await drop(1, overSepRow(4, 0))
        expect(Tabs.list.filter(t => t.pinned).map(t => t.id)).toStrictEqual([1, 4, 2, 3])
        expect(marks()).toStrictEqual(['1<Out', '4<In', '3>>'])
      })

      // 1's section: 6 with its child 7, then 8; the container holds 6 and 8
      const NEST = [
        { id: 1, pinned: true },
        { id: 2, pinned: true },
        { id: 3 },
        { id: 6, parentId: 1, seps: [{ name: 'In', box: true }] },
        { id: 7, parentId: 6 },
        { id: 8, parentId: 1, sepEnd: 1 },
      ]

      test('a head with a branch dropped right below itself stays the head', async () => {
        setup(position, NEST)
        await drop([6, 7], overBarRow(8, 0.1))
        expect(Tabs.list.map(t => t.id)).toStrictEqual([1, 2, 3, 6, 7, 8])
        expect(marks()).toStrictEqual(['6<In', '8>'])
      })

      test('tabs dragged with the head and dropped right below it stay in its container', async () => {
        setup(position, TWO)
        // 2 heads Box; 1, above it, comes with it to the place right below 2
        await drop([1, 2], overTab(3, 0.1, true))
        expect(Tabs.list.filter(t => t.pinned).map(t => t.id)).toStrictEqual([1, 2, 3, 4, 5])
        expect(marks()).toStrictEqual(['1<Box', '3>', '5<Low>'])
      })

      // Pinned 1 2 3 4 5: Box holds 2, 3 and 4
      const RUN = [
        { id: 1, pinned: true },
        { id: 2, pinned: true, seps: [{ name: 'Box', box: true }] },
        { id: 3, pinned: true },
        { id: 4, pinned: true, sepEnd: 1 },
        { id: 5, pinned: true },
        { id: 6 },
      ]

      test('the end tab and the tab above it, dropped on their own place, keep the end', async () => {
        setup(position, RUN)
        await drop([3, 4], overTab(3, 0.1, true))
        expect(Tabs.list.filter(t => t.pinned).map(t => t.id)).toStrictEqual([1, 2, 3, 4, 5])
        expect(marks()).toStrictEqual(['2<Box', '4>'])
      })

      test('the head tab and the tab below it, dropped on their own place, keep the head', async () => {
        setup(position, RUN)
        await drop([2, 3], overTab(4, 0.1, true))
        expect(Tabs.list.filter(t => t.pinned).map(t => t.id)).toStrictEqual([1, 2, 3, 4, 5])
        expect(marks()).toStrictEqual(['2<Box', '4>'])
      })

      test('tabs dragged with the end tab and dropped right above it stay in its container', async () => {
        setup(position, TWO)
        // 3 ends Box; 4, below it, comes with it to the place right above 3
        await drop([3, 4], overTab(3, 0.1, true))
        expect(Tabs.list.filter(t => t.pinned).map(t => t.id)).toStrictEqual([1, 2, 3, 4, 5])
        expect(marks()).toStrictEqual(['2<Box', '4>', '5<Low>'])
      })
    })

    test('a drop on the bar below its rows still pins the tab last', async () => {
      setup(position, BRANCH)
      dragTab(7)
      const bar = document.createElement('div')
      bar.setAttribute('data-dnd-type', 'pinned-bar')
      bar.setAttribute('data-dnd-id', 'p1')
      const e = { ...NO_KEYS, target: bar, clientX: 1, clientY: 1 } as unknown as DragEvent
      DnD.onDragEnter(e)

      await dropInBar(e)
      expect(Tabs.byId[7]?.pinned).toBe(true)
      expect(Tabs.list.map(t => t.id)).toStrictEqual([1, 2, 3, 7, 4, 5, 6])
    })
  })
})
