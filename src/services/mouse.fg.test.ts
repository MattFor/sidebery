import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Tab, TabsPanel } from 'src/types'
import { ItemBoundsType, PanelType } from 'src/enums'
import * as D from 'src/defaults'
import * as Tabs from 'src/services/tabs.fg'
import * as Mouse from 'src/services/mouse.fg'
import * as Sidebar from 'src/services/sidebar.fg'
import * as Settings from 'src/services/settings'
import * as Selection from 'src/services/selection.fg'
import * as Windows from 'src/services/windows.fg'
import { addMTab, resetMTabs, setDefaultMTabPanel } from 'src/defaults/mocks.tabs.fg'
import { addMPanel, resetMSidebar } from 'src/defaults/mocks.sidebar.fg'

// Rows are 20px high: the pinned bar from 0, the panel's list from 200
const ROW = 20
const LIST_TOP = 200

describe('Drags over tab rows', () => {
  const discard = vi.fn((_ids: ID[]) => Promise.resolve())
  const remove = vi.fn((_ids: ID[]) => Promise.resolve())
  const click = vi.fn()
  const tab = (id: ID) => Tabs.byId[id] as Tab
  const unload = (...ids: ID[]) => ids.forEach(id => (tab(id).discarded = true))
  const selected = () =>
    Selection.ids()
      .map(Number)
      .sort((a, b) => a - b)

  // Pinned 1 2 3 4 5, 3 heads a section of 6 and 7; panel 8 9
  beforeEach(() => {
    vi.useFakeTimers()
    for (const fn of [discard, remove, click]) fn.mockClear()
    Settings.resetSettings()
    Settings.state.tabsTree = true
    Settings.state.pinnedTabsList = true
    Settings.state.pinnedTabsPosition = 'panel'
    Settings.state.nativeHighlight = false
    ;(browser as any).sessions = { setTabValue: vi.fn(() => Promise.resolve()) }
    ;(browser.tabs as any).discard = discard
    ;(browser.tabs as any).remove = remove
    ;(browser.tabs as any).update = vi.fn(() => Promise.resolve({}))
    ;(browser.tabs as any).moveInSuccession = vi.fn(() => Promise.resolve())
    addMPanel({ type: PanelType.tabs, id: 'p1' })
    Sidebar.reactive.nav = [...Sidebar.nav]
    setDefaultMTabPanel('p1')
    Sidebar.setActivePanelId('p1')
    Windows.setCurrentId(10)
    for (const id of [1, 2, 3, 4, 5]) addMTab({ id, pinned: true })
    for (const id of [6, 7]) addMTab({ id, parentId: 3 })
    for (const id of [8, 9]) addMTab({ id })
    draw()
  })
  afterEach(() => {
    Mouse.stopMultiSelection()
    Selection.resetSelection()
    vi.useRealTimers()
    Tabs.cancelCachingTabsData()
    Tabs.cancelSavingTabData()
    Tabs.setPinned([])
    Tabs.reactive.pinnedIds = []
    document.body.innerHTML = ''
    resetMTabs()
    resetMSidebar()
    Windows.setCurrentId(D.NOID)
    Settings.resetSettings()
  })

  function draw(barHeight = LIST_TOP) {
    Sidebar.recalcTabsPanels()
    Tabs.updateTabsTree()
    Sidebar.recalcVisibleTabs()
    const panel = Sidebar.panelsById.p1 as TabsPanel
    panel.topOffset = barHeight
    // a list that does not scroll
    panel.scrollEl = {
      offsetHeight: 1000,
      get scrollTop() {
        return 0
      },
      set scrollTop(_) {},
    } as HTMLElement
    document.body.innerHTML = '<div class="PinnedTabsBar"></div>'
    const bar = document.body.firstElementChild as HTMLElement
    const at = (el: HTMLElement, top: number, height: number) =>
      (el.getBoundingClientRect = () => ({ top, bottom: top + height }) as DOMRect)
    at(bar, 0, barHeight)
    const row = (id: ID, box: HTMLElement, top: number) => {
      tab(id).el = box.appendChild(document.createElement('div'))
      at(tab(id).el as HTMLElement, top, ROW)
    }
    Tabs.barTabIds(panel).forEach((id, i) => row(id, bar, i * ROW))
    panel.bounds = panel.reactive.visibleTabIds.map((id, i) => {
      row(id, document.body, barHeight + i * ROW)
      return { type: ItemBoundsType.Tab, id, start: i * ROW, end: (i + 1) * ROW - 1 } as any
    })
  }
  // A container around 1 to 5: every row of the bar follows the pinned tab action
  function boxed() {
    Tabs.setSeps(tab(1), [{ name: 'Pins', box: true }])
    Tabs.setSepEnd(tab(5), 1)
  }
  const y = (id: ID) => {
    const r = (tab(id).el as HTMLElement).getBoundingClientRect()
    return (r.top + r.bottom) / 2
  }
  const move = (clientY: number, buttons = 4) =>
    Mouse.onMouseMove(new MouseEvent('mousemove', { clientY, buttons }))
  function press(id: ID, button = 1, mods: MouseEventInit = {}) {
    const e = new MouseEvent('mousedown', { clientY: y(id), button, ...mods })
    const action = button === 1 ? Tabs.middleAction(tab(id), e) : undefined
    Mouse.startMultiSelection(e, id, action, click)
  }
  function drag(from: ID, to: ID, button = 1, mods: MouseEventInit = {}) {
    press(from, button, mods)
    move((y(from) + y(to)) / 2)
    move(y(to))
  }

  test('a middle drag over the pinned list selects its rows and unloads them', () => {
    drag(1, 4)
    expect(selected()).toStrictEqual([1, 2, 3, 4, 6, 7])
    move(y(2))
    expect(selected()).toStrictEqual([1, 2])
    Mouse.endMiddlePress()
    expect(discard.mock.calls).toStrictEqual([[[1, 2]]])
    expect(remove).not.toHaveBeenCalled()
    expect(Selection.isSet()).toBe(false)
  })

  test('one loaded tab in the drag: nothing closes; all unloaded: they close', () => {
    boxed()
    unload(1, 2)
    drag(1, 3)
    Mouse.endMiddlePress()
    expect(discard).toHaveBeenCalledOnce()
    expect(remove).not.toHaveBeenCalled()

    discard.mockClear()
    unload(3)
    drag(1, 3)
    Mouse.endMiddlePress()
    expect(discard).not.toHaveBeenCalled()
    expect(remove.mock.calls).toStrictEqual([[[3, 2, 1]]])
  })

  test('an unload drag goes on into the panel, and takes the branch of a folded head', () => {
    tab(3).folded = true
    tab(6).invisible = tab(7).invisible = true
    draw()
    boxed()
    drag(3, 8)
    expect(selected()).toStrictEqual([3, 4, 5, 6, 7, 8])
    unload(3, 4, 5, 8)
    Mouse.endMiddlePress()
    // 6 and 7 are loaded still
    expect(remove).not.toHaveBeenCalled()
    expect(discard).toHaveBeenCalledOnce()
  })

  test('a slip on the pressed row, or back to it, is a click', () => {
    unload(1)
    press(1)
    move(y(1) + 7)
    Mouse.endMiddlePress()
    drag(1, 4)
    move(y(1))
    Mouse.endMiddlePress()
    expect(click).toHaveBeenCalledTimes(2)
    expect(discard).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
  })

  test('a drag that closes takes no row that a middle click unloads', () => {
    drag(8, 2)
    // the head 3 is passed over, 1 2 4 5 are plain pinned tabs
    expect(selected()).toStrictEqual([6, 7, 8])
    move(y(3))
    expect(selected()).toStrictEqual([3, 6, 7, 8])
    Mouse.endMiddlePress()
    expect(remove.mock.calls[0][0].map(Number).sort()).toStrictEqual([3, 6, 7, 8])

    boxed()
    drag(8, 1)
    expect(selected()).toStrictEqual([8])
  })

  test('a modifier that unloads works on any row', () => {
    drag(9, 7, 1, { ctrlKey: true })
    expect(selected()).toStrictEqual([4, 5, 7, 8, 9])
    Mouse.endMiddlePress()
    expect(discard).toHaveBeenCalledOnce()
  })

  test('a drag takes no row that is scrolled out of the pinned list', () => {
    // 1 2 3 are in sight; 6 7 4 5 lie behind the panel's rows
    draw(3 * ROW)
    drag(8, 9)
    expect(selected()).toStrictEqual([8, 9])
    Mouse.stopMultiSelection()
    drag(2, 9)
    expect(selected()).toStrictEqual([2, 3, 8, 9])
  })

  test('a drag that is called off leaves nothing selected', () => {
    drag(1, 4)
    move(y(4), 0)
    expect(selected()).toStrictEqual([])
    Mouse.endMiddlePress()
    expect(discard).not.toHaveBeenCalled()
  })

  test('a right drag selects pinned rows or unpinned rows, not both', () => {
    drag(2, 8, 2)
    expect(selected()).toStrictEqual([2, 3, 4, 5])
    Mouse.stopMultiSelection()
    expect(selected()).toStrictEqual([2, 3, 4, 5])
    Selection.resetSelection()
    drag(6, 8, 2)
    expect(selected()).toStrictEqual([6, 7, 8])
  })

  test('what a middle click does: modifiers first, "none" does nothing to a pinned tab', () => {
    const ctrl = new MouseEvent('mousedown', { ctrlKey: true })
    expect(Tabs.middleAction(tab(8))).toBe('close')
    expect(Tabs.middleAction(tab(1))).toBe('discard')
    expect(Tabs.middleAction(tab(8), ctrl)).toBe('discard')
    Settings.state.tabMiddleClickCtrl = 'none'
    expect(Tabs.middleAction(tab(8), ctrl)).toBe('close')
    Settings.state.tabPinnedMiddleClick = 'none'
    expect(Tabs.middleAction(tab(1))).toBe('none')
  })

  test('an unloaded folded parent does not close loaded child tabs', () => {
    Settings.state.rmChildTabs = 'folded'
    Settings.updPrecalcSettings()
    tab(3).folded = true
    unload(3)
    Tabs.discardOrCloseTabs([3])
    expect(discard.mock.calls).toStrictEqual([[[3, 6, 7]]])
    unload(6, 7)
    Tabs.discardOrCloseTabs([3])
    expect(remove).toHaveBeenCalledOnce()
  })
})
