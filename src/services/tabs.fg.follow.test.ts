import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { DragType, DropType, PanelType } from 'src/enums'
import type { Tab, TabsPanel } from 'src/types'
import * as D from 'src/defaults'
import * as Utils from 'src/utils'
import * as DnD from 'src/services/drag-and-drop.fg'
import * as Keybindings from 'src/services/keybindings.fg'
import * as Selection from 'src/services/selection.fg'
import * as Settings from 'src/services/settings'
import * as Sidebar from 'src/services/sidebar.fg'
import * as Tabs from 'src/services/tabs.fg'
import * as Windows from 'src/services/windows.fg'
import { addMTab, resetMTabs, setDefaultMTabPanel } from 'src/defaults/mocks.tabs.fg'
import { addMPanel, resetMSidebar } from 'src/defaults/mocks.sidebar.fg'

const WIN = 10

/** Tabs as Firefox keeps them: it answers late, keeps pinned tabs first and tells of every change */
class FakeBrowser {
  tabs: { id: ID; pinned: boolean }[] = []
  on: Record<string, (...args: any[]) => unknown> = {}
  calls: string[] = []
  delay = 30
  active: ID = D.NOID

  constructor() {
    const names = ['Created', 'Updated', 'Removed', 'Moved', 'Detached', 'Attached', 'Activated']
    for (const name of names) {
      ;(browser.tabs as any)['on' + name] = {
        addListener: (fn: any) => (this.on[name] = fn),
        removeListener: () => delete this.on[name],
      }
    }
    Object.assign(browser.tabs as any, {
      query: async () => (await this.wait(), this.native()),
      update: async (id: ID, props: { pinned?: boolean }) => {
        if (props.pinned === undefined) return
        this.calls.push(`${props.pinned ? 'pin' : 'unpin'} ${id}`)
        await this.wait()
        this.pin(id, props.pinned)
        await this.wait()
      },
      move: async (ids: ID | ID[], to: { index: number }) => {
        const list = [ids].flat()
        this.calls.push(`move ${list.join()}`)
        await this.wait()
        if (list.some(id => !this.find(id))) throw new Error('Invalid tab ID')
        // as ext-tabs.js: the rest line up after the first, a place among the other kind is refused
        let last = -1
        for (const id of list) {
          const pos = this.tabs.findIndex(t => t.id === id)
          let at = Math.min(to.index, this.tabs.length - 1)
          if (last !== -1) at = pos <= last ? last : last + 1
          const pins = this.tabs.filter(t => t.pinned).length
          if (this.find(id)?.pinned ? at > pins : at < pins) continue
          this.move(id, this.placeFor(id, at))
          last = at
        }
        await this.wait()
      },
      moveInSuccession: () => Promise.resolve(),
      hide: () => Promise.resolve(),
      show: () => Promise.resolve(),
      highlight: async ({ tabs }: { tabs: number[] }) => {
        await this.wait()
        const id = this.tabs[tabs[0]].id
        if (id === this.active) return
        this.calls.push(`activate ${id}`)
        this.on.Activated?.({ tabId: id, previousTabId: this.active, windowId: WIN })
        this.active = id
      },
    })
    ;(browser as any).sessions = {
      setTabValue: () => Promise.resolve(),
      setWindowValue: () => Promise.resolve(),
    }
  }

  wait = () => Utils.sleep(this.delay)
  find = (id: ID) => this.tabs.find(t => t.id === id)
  native = () =>
    this.tabs.map((t, index) => ({ ...t, index, windowId: WIN, active: t.id === this.active }))
  order = () => this.tabs.map(t => (t.pinned ? `${t.id}*` : `${t.id}`)).join(' ')

  placeFor(id: ID, index: number): number {
    const pins = this.tabs.filter(t => t.pinned).length
    if (this.find(id)?.pinned) return Math.min(index, pins - 1)
    return Math.min(Math.max(index, pins), this.tabs.length - 1)
  }

  move(id: ID, toIndex: number, silent = false) {
    const fromIndex = this.tabs.findIndex(t => t.id === id)
    if (fromIndex === toIndex) return
    this.tabs.splice(toIndex, 0, ...this.tabs.splice(fromIndex, 1))
    if (!silent) this.on.Moved?.(id, { windowId: WIN, fromIndex, toIndex })
  }

  open(tab: { id: ID; title: string; url: string }, index = this.tabs.length) {
    this.tabs.splice(index, 0, { id: tab.id, pinned: false })
    const state = { windowId: WIN, active: false, status: 'complete', discarded: false }
    this.on.Created?.({ ...tab, ...state, index, pinned: false })
  }

  close(id: ID) {
    this.tabs = this.tabs.filter(t => t.id !== id)
    this.on.Removed?.(id, { windowId: WIN, isWindowClosing: false })
  }

  pin(id: ID, pinned: boolean) {
    const tab = this.find(id)
    if (!tab || tab.pinned === pinned) return
    const pins = this.tabs.filter(t => t.pinned).length
    this.move(id, pinned ? pins : pins - 1)
    tab.pinned = pinned
    this.on.Updated?.(id, { pinned }, { id, pinned, windowId: WIN })
  }
}

describe('The tab list and the browser', () => {
  let fx: FakeBrowser

  beforeEach(() => {
    vi.useFakeTimers()
    Settings.resetSettings()
    Settings.state.tabsTree = true
    Settings.state.pinnedTabsPosition = 'top'
    Settings.state.pinnedTabsList = true
    Windows.setCurrentId(WIN)
    fx = new FakeBrowser()
  })

  afterEach(async () => {
    await vi.advanceTimersByTimeAsync(5000)
    Tabs.setReady(false)
    Tabs.resetTabsListeners()
    Tabs.cancelCachingTabsData()
    Tabs.cancelSavingTabData()
    vi.useRealTimers()
    Tabs.setPinned([])
    Tabs.reactive.pinnedIds = []
    resetMTabs()
    resetMSidebar()
    DnD.reset()
    Selection.resetSelection()
    Windows.setCurrentId(D.NOID)
    Settings.resetSettings()
  })

  /** Tabs 1 to pins are pinned, the rest up to count stand in the panels, p1 when marks name none */
  function setup(count: number, pins: number, marks: Record<ID, object> = {}, panels = ['p1']) {
    for (const id of panels) addMPanel({ type: PanelType.tabs, id })
    Sidebar.reactive.nav = [...Sidebar.nav]
    setDefaultMTabPanel('p1')
    Sidebar.setActivePanelId('p1')
    for (let id = 1; id <= count; id++) {
      addMTab({ id, pinned: id <= pins, ...marks[id] })
      fx.tabs.push({ id, pinned: id <= pins })
    }
    fx.active = 1
    Tabs.setActiveId(1)
    refresh()
    Tabs.setReady(true)
    Tabs.setupTabsListeners()
  }
  function refresh() {
    Sidebar.recalcTabsPanels()
    Tabs.updateTabsTree()
    Sidebar.recalcVisibleTabs()
  }
  const list = () => Tabs.list.map(t => (t.pinned ? `${t.id}*` : `${t.id}`)).join(' ')
  const panel = () => (Sidebar.panelsById.p1 as any).reactive.visibleTabIds as ID[]
  const inPanel = (id: ID) => (Sidebar.panelsById[id] as TabsPanel).tabs.map(t => t.id)
  const panelRows = () =>
    inPanel('p1').filter(id => !Tabs.byId[Tabs.byId[id]?.parentId ?? D.NOID]?.pinned)
  const quiet = () => vi.advanceTimersByTimeAsync(3000)
  const inStep = async () => {
    await quiet()
    expect(list()).toBe(fx.order())
    expect(Tabs.list.filter(t => t.moving || t.unpinning)).toStrictEqual([])
    expect(Tabs.pinned.map(t => t.id)).toStrictEqual(fx.tabs.filter(t => t.pinned).map(t => t.id))
  }
  function drag(
    ids: ID[],
    over: { index: number; parentId?: ID; pin?: boolean; inside?: boolean }
  ) {
    const pinnedTabs = Tabs.byId[ids[0]]?.pinned
    const items = ids.map(id => ({ id, parentId: Tabs.byId[id]?.parentId }))
    const from = { windowId: WIN, panelId: 'p1', pinnedTabs, x: 0, y: 0 }
    DnD.start({ type: DragType.Tabs, items, ...from }, DropType.Tabs)
    DnD.reactive.dstIndex = over.index
    DnD.reactive.dstParentId = over.parentId ?? D.NOID
    DnD.reactive.dstPin = !!over.pin
    DnD.reactive.dstInPinned = !!over.inside
    return () => {
      if (over.pin || over.inside) DnD.onPinnedBarDrop()
      return DnD.onDrop({ dataTransfer: { types: [] } } as unknown as DragEvent)
    }
  }

  test('a task that fails does not lock the queue', async () => {
    const queue = new Utils.AsyncQueue()
    const failing = queue.add(() => Promise.reject(new Error('Invalid tab ID')))
    const waiting = queue.add(() => Promise.resolve(1))
    await expect(failing).rejects.toThrow()
    await expect(waiting).resolves.toBe(1)
    await expect(queue.add(() => Promise.resolve(2))).resolves.toBe(2)
    expect(queue.busy).toBe(false)
  })

  test('a move the browser refuses leaves the sidebar following it', async () => {
    setup(6, 2)
    const gone = Tabs.byId[5] as Tab
    fx.tabs.splice(4, 1)
    const moved = Tabs.moveNativeToOwnPlace(gone)
    fx.on.Removed(5, { windowId: WIN, isWindowClosing: false })
    await quiet()
    await moved
    fx.move(6, 2)
    await inStep()
    expect(list()).toBe('1* 2* 6 3 4')
  })

  test('two drops in a row both land, though the browser answers late', async () => {
    fx.delay = 500
    setup(8, 4)
    const first = drag([7], { index: 1, pin: true })()
    await vi.advanceTimersByTimeAsync(50)
    const second = drag([2], { index: 4, pin: true })
    await vi.advanceTimersByTimeAsync(700)
    expect(DnD.reactive.dstIndex).toBe(4)
    expect(DnD.isStarted).toBe(true)
    await Promise.all([vi.advanceTimersByTimeAsync(9000), first, second()])
    await inStep()
    expect(list()).toBe('1* 7* 3* 2* 4* 5 6 8')
  })

  test('drops asked for at once run one after another, each at the tab it aimed at', async () => {
    fx.delay = 200
    setup(8, 2)
    const moves = [
      Tabs.move([{ id: 3 }], {}, { index: 8, panelId: 'p1', parentId: D.NOID }),
      Tabs.move([{ id: 8 }], {}, { index: 2, panelId: 'p1', parentId: D.NOID }),
      Tabs.move([{ id: 5 }], {}, { index: 7, panelId: 'p1', parentId: D.NOID }),
    ]
    await Promise.all([vi.advanceTimersByTimeAsync(9000), ...moves])
    await inStep()
    expect(list()).toBe('1* 2* 8 4 6 7 5 3')
  })

  test('a place on the wrong side of the pinned tabs goes to the border', async () => {
    setup(6, 3)
    const first = Tabs.move([{ id: 6 }], {}, { index: 1, panelId: 'p1', pinned: false })
    await Promise.all([quiet(), first])
    expect(list()).toBe('1* 2* 3* 6 4 5')
    const second = Tabs.move([{ id: 1 }], {}, { index: 6, panelId: 'p1', pinned: true })
    await Promise.all([quiet(), second])
    await inStep()
    expect(list()).toBe('2* 3* 1* 6 4 5')
  })

  test('an unpinned tab left among the pinned ones goes back to its place', async () => {
    setup(9, 7, {
      5: { seps: [{ id: 's5', name: 'Forges', box: true }] },
      6: { sepEnd: 1 },
    })
    // Tailscale on 2026-12-27: the browser unpinned tab 3, the sidebar missed its move
    fx.move(3, 6, true)
    fx.tabs[6].pinned = false
    const stray = Tabs.byId[3] as Tab
    stray.reactive.pinned = stray.pinned = false
    refresh()
    expect(panel()).toContain(5)

    Tabs.checkSync()
    await inStep()
    expect(list()).toBe('1* 2* 4* 5* 6* 7* 3 8 9')
    expect(panel()).toStrictEqual([3, 8, 9])
    expect(Tabs.byId[5]?.seps?.[0].name).toBe('Forges')
    expect(Tabs.byId[6]?.sepEnd).toBe(1)
  })

  test('a move that was missed is found after the next one', async () => {
    setup(8, 2, { 4: { folded: true, isParent: true }, 5: { parentId: 4 } })
    fx.move(8, 2, true)
    fx.move(3, 4)
    await inStep()
    expect(list()).toBe('1* 2* 8 4 3 5 6 7')
  })

  const TWO = { 4: { panelId: 'p2' }, 5: { panelId: 'p2' }, 6: { panelId: 'p2' } }

  test('moves that wait keep the tabs of each panel together', async () => {
    fx.delay = 300
    setup(6, 0, TWO, ['p1', 'p2'])
    const parentId = D.NOID
    const moves = [
      Tabs.move([{ id: 1 }], {}, { index: 3, panelId: 'p1', parentId }),
      Tabs.move([{ id: 4 }], {}, { index: 6, panelId: 'p2', parentId }),
      Tabs.move([{ id: 2 }], {}, { index: 3, panelId: 'p1', parentId }),
    ]
    await Promise.all([vi.advanceTimersByTimeAsync(9000), ...moves])
    await inStep()
    expect([inPanel('p1'), inPanel('p2')]).toStrictEqual([
      [3, 1, 2],
      [5, 6, 4],
    ])
  })

  test('a place outside of the panel goes to its border', async () => {
    setup(6, 1, TWO, ['p1', 'p2'])
    const dst = { index: 0, panelId: 'p2', parentId: D.NOID, pinned: false }
    await Promise.all([quiet(), Tabs.move([{ id: 6 }], {}, dst)])
    await inStep()
    expect([inPanel('p1'), inPanel('p2')]).toStrictEqual([
      [2, 3],
      [6, 4, 5],
    ])
  })

  test('a tab among those of another panel is drawn again', async () => {
    setup(6, 0, TWO, ['p1', 'p2'])
    const first = Tabs.byId[1] as Tab
    first.panelId = 'p2'
    refresh()
    expect(inPanel('p1')).toStrictEqual([])
    Tabs.checkSync()
    await inStep()
    expect([inPanel('p1'), inPanel('p2')]).toStrictEqual([
      [1, 2, 3],
      [4, 5, 6],
    ])
  })

  test('a change that never ends does not stop the repair', async () => {
    setup(6, 2)
    Tabs.setRemovingTabs([99])
    Tabs.setIgnoreTabsEventsState(true)
    ;(Tabs.byId[4] as Tab).moving = true
    fx.move(6, 2)
    await vi.advanceTimersByTimeAsync(15000)
    await inStep()
    expect(Tabs.ignoreTabsEvents).toBe(false)
  })

  test.each([
    ['a folded parent goes to the front alone', 5, 0],
    ['a child leaves a folded branch', 6, 8],
  ])('%s: no other tab goes into the branch', async (_, id, to) => {
    for (const silent of [true, false]) {
      resetMTabs()
      resetMSidebar()
      Tabs.resetTabsListeners()
      fx.tabs = []
      setup(9, 0, { 5: { folded: true }, 6: { parentId: 5 }, 7: { parentId: 5 } })
      fx.move(id, to, silent)
      Tabs.checkSync()
      await inStep()
      const others = [1, 2, 3, 4, 8, 9].map(o => Tabs.byId[o] as Tab)
      expect(others.filter(t => t.invisible || t.parentId !== D.NOID)).toStrictEqual([])
    }
  })

  test('a drop of two tabs onto the place of one of them lands as in the browser', async () => {
    setup(8, 0)
    const dst = { index: 5, panelId: 'p1', parentId: D.NOID }
    await Promise.all([quiet(), Tabs.move([{ id: 6 }, { id: 2 }], {}, dst)])
    expect(list()).toBe('1 3 4 5 6 2 7 8')
    await inStep()
  })

  test('a drop into a panel that is gone changes nothing', async () => {
    setup(4, 1)
    await Promise.all([quiet(), drag([3], { index: 1, pin: true })])
    const done = Tabs.inTurn({ index: 0 }, () =>
      Tabs.moveInWindow([{ id: 3 }], { index: 0, panelId: 'gone', pinned: true })
    )
    await Promise.all([quiet(), done])
    expect(list()).toBe('1* 2 3 4')
  })

  test('a tree update of a part keeps the marks around it', () => {
    setup(8, 0, { 7: { parentId: 6 }, 8: { parentId: 6 } })
    const parent = Tabs.byId[6] as Tab
    parent.reactive.isParent = parent.isParent = false
    Tabs.updateTabsTree(6, 20)
    expect(treeFaults()).toStrictEqual([])
  })

  test('a list in step is left alone', async () => {
    setup(5, 2)
    const query = vi.spyOn(browser.tabs, 'query')
    const splice = vi.spyOn(Tabs.list, 'splice')
    Tabs.checkSync()
    await quiet()
    expect(query).toHaveBeenCalledTimes(1)
    expect(splice).not.toHaveBeenCalled()
  })

  /** What is wrong in the tree: marks and levels that do not fit the parents, branches torn apart */
  function treeFaults(): string[] {
    const out: string[] = []
    Tabs.list.forEach((t, i) => {
      if (t.index !== i) out.push(`${t.id} has index ${t.index} at ${i}`)
      const parent = Tabs.byId[t.parentId]
      if (t.pinned ? t.parentId !== D.NOID : t.parentId !== D.NOID && !parent)
        out.push(`${t.id} has parent ${t.parentId}`)
      const kids = Tabs.list.filter(k => k.parentId === t.id)
      if (t.isParent !== kids.length > 0) out.push(`${t.id} isParent ${t.isParent}`)
      if (t.lvl !== (parent && !parent.pinned ? parent.lvl + 1 : 0))
        out.push(`${t.id} lvl ${t.lvl}`)
      if (parent && !parent.pinned) {
        for (let k = i - 1; k >= 0 && Tabs.list[k] !== parent; k--) {
          if (!Tabs.findAncestor(Tabs.list[k], a => a === parent)) {
            out.push(`${t.id} is apart from its parent ${parent.id}`)
            break
          }
        }
      }
    })
    return out
  }

  // The tree of a real sidebar: branches of pinned tabs first in the panel, then plain ones
  const TREE: Record<ID, object> = {
    7: { parentId: 2 },
    8: { parentId: 7 },
    9: { parentId: 2 },
    10: { parentId: 4 },
    12: { parentId: 11 },
    13: { parentId: 12 },
    14: { parentId: 11 },
    17: { parentId: 16 },
    3: { seps: [{ id: 's3', name: 'Mail', box: true }] },
    4: { sepEnd: 1 },
  }

  const PANELS = {
    15: { panelId: 'p2' },
    16: { panelId: 'p2' },
    17: { panelId: 'p2', parentId: 16 },
  }
  const LAST = { 18: { panelId: 'p3' }, 19: { panelId: 'p3' }, 20: { panelId: 'p3', parentId: 19 } }

  test.each([...Array(60).keys()])('random changes from both sides, seed %i', async seed => {
    if (seed % 2) setup(20, 6, TREE)
    else setup(20, 6, { ...TREE, ...PANELS, ...LAST }, ['p1', 'p2', 'p3'])
    expect(treeFaults()).toStrictEqual([])
    let state = seed + 1
    const rnd = (n: number) => {
      state = (state * 48271) % 2147483647
      return state % n
    }
    const some = () => Tabs.list[rnd(Tabs.list.length)].id
    const did: string[] = []
    const elsewhere = () => {
      const id = some()
      const kind = rnd(5)
      if (kind === 0) {
        did.push(`pin or unpin ${id}`)
        fx.pin(id, !fx.find(id)?.pinned)
      } else if (kind === 1 && fx.tabs.length > 12) {
        did.push(`close ${id}`)
        fx.tabs = fx.tabs.filter(t => t.id !== id)
        fx.on.Removed(id, { windowId: WIN, isWindowClosing: false })
      } else {
        const to = fx.placeFor(id, rnd(fx.tabs.length))
        did.push(`move ${id} to ${to}`)
        fx.move(id, to)
      }
    }
    const drop = () => {
      const ids = [...new Set([some(), ...(rnd(2) ? [some()] : [])])]
      const items = Tabs.list.filter(
        t => ids.includes(t.id) || Tabs.findAncestor(t, a => !a.pinned && ids.includes(a.id))
      )
      const over = Tabs.byId[some()] as Tab
      const pin = over.pinned && !!rnd(2)
      if (!over.pinned && items.includes(over)) return
      did.push(`drop ${items.map(t => t.id).join()} ${pin ? 'beside' : 'on'} ${over.id}`)
      // the panel under the pointer is the one in front
      if (!over.pinned) Sidebar.setActivePanelId(over.panelId)
      void drag(
        items.map(t => t.id),
        pin
          ? { index: over.index, pin }
          : { index: over.pinned ? over.index : -1, parentId: over.id, inside: over.pinned }
      )()
    }
    for (let step = 0; step < 25; step++) {
      fx.delay = [0, 30, 300][rnd(3)]
      if (rnd(2)) drop()
      else elsewhere()
      for (let more = [0, 0, 1, 2][rnd(4)]; more--;) {
        await vi.advanceTimersByTimeAsync(rnd(400))
        if (rnd(2)) drop()
        else elsewhere()
      }
      await vi.advanceTimersByTimeAsync(6000)
      const last = did.slice(-4).join('; ')
      const drawn = Sidebar.panels.reduce((n, p) => n + ((p as TabsPanel).tabs?.length ?? 0), 0)
      expect([last, drawn]).toStrictEqual([last, Tabs.list.filter(t => !t.pinned).length])
      expect(`${last}: ${list()}`).toBe(`${last}: ${fx.order()}`)
      expect([last, ...treeFaults()]).toStrictEqual([last])
    }
  })

  test('a tab of a pinned branch moved into another branch does not cut it in two', async () => {
    setup(8, 2, { 3: { parentId: 1 }, 5: { parentId: 4 }, 6: { parentId: 5 }, 7: { parentId: 5 } })
    fx.move(3, 5)
    await inStep()
    expect(list()).toBe('1* 2* 4 5 6 3 7 8')
    expect([5, 6, 3, 7, 8].map(id => Tabs.byId[id]?.parentId)).toStrictEqual([4, 5, 5, 5, D.NOID])
    expect(treeFaults()).toStrictEqual([])
  })

  test('a move made elsewhere keeps the selection', async () => {
    setup(8, 2)
    Selection.selectTab(5)
    fx.move(8, 3)
    await inStep()
    expect(Selection.ids()).toStrictEqual([5])
  })

  test('a tab opened or closed elsewhere keeps the selection of the other tabs', async () => {
    setup(8, 2)
    Selection.selectTabs([5, 6])
    fx.close(8)
    await inStep()
    expect(Selection.ids()).toStrictEqual([5, 6])
    fx.open({ id: 9, title: 'New', url: 'https://a.example/9' })
    await inStep()
    expect(Selection.ids()).toStrictEqual([5, 6])
    fx.close(5)
    await inStep()
    expect(Selection.ids()).toStrictEqual([6])
  })

  test('a drop activates no other tab and leaves folded containers folded', async () => {
    Settings.state.nativeHighlight = true
    Settings.state.tabsSepsAutoExpand = true
    const box = { seps: [{ name: 'Box', box: true, folded: true }] }
    setup(12, 7, { 4: box, 7: { sepEnd: 1 } })
    fx.active = 11
    fx.delay = 100
    Tabs.setActiveId(11)
    Object.assign(Tabs.byId[11] ?? {}, { active: true })
    Selection.selectTabs([10, 11])
    await quiet()
    await Promise.all([drag([10, 11], { index: 3, pin: true })(), quiet()])
    await inStep()
    expect(list()).toBe('1* 2* 3* 10* 11* 4* 5* 6* 7* 8 9 12')
    expect(fx.calls.filter(c => c.startsWith('activate'))).toStrictEqual([])
    expect(Tabs.byId[4]?.seps?.[0].folded).toBe(true)
  })

  test('closed tabs of a pinned branch come back to their places', async () => {
    setup(8, 2, { 3: { parentId: 1 }, 4: { parentId: 1 }, 5: { parentId: 1 }, 7: { parentId: 6 } })
    for (const id of [3, 4]) {
      Object.assign(Tabs.byId[id] ?? {}, { title: `t${id}`, url: `https://a.example/${id}` })
    }
    fx.close(3)
    fx.close(4)
    await inStep()
    for (const [was, id] of [
      [4, 14],
      [3, 13],
    ]) {
      ;(browser.sessions as any).getTabValue = () => Promise.resolve({ id: was })
      fx.open({ id, title: `t${was}`, url: `https://a.example/${was}` }, 2)
      await inStep()
    }
    expect(list()).toBe('1* 2* 13 14 5 6 7 8')
    expect(fx.calls).toStrictEqual([])
    expect([13, 14, 5].map(id => Tabs.byId[id]?.parentId)).toStrictEqual([1, 1, 1])
  })

  test('a branch is pinned by its root', async () => {
    setup(8, 2, { 5: { parentId: 4 }, 6: { parentId: 5 } })
    Tabs.pinTabs([4, 5, 6, 8])
    await inStep()
    expect(list()).toBe('1* 2* 4* 8* 3 5 6 7')
    expect([5, 6].map(id => Tabs.byId[id]?.parentId)).toStrictEqual([4, 5])
  })

  test('the move keys pass over the branches drawn in the pinned list', async () => {
    setup(8, 2, { 3: { parentId: 1 }, 5: { parentId: 2 } })
    const press = async (id: ID, dir: 1 | -1) => {
      Tabs.setActiveId(id)
      await Promise.all([Keybindings.TESTING.onKeyMoveTabs(dir), quiet()])
      await inStep()
    }
    await press(4, 1)
    expect(Tabs.byId[4]?.parentId).toBe(D.NOID)
    expect(panelRows()).toStrictEqual([6, 4, 7, 8])
    await press(4, -1)
    expect(panelRows()).toStrictEqual([4, 6, 7, 8])
    await press(4, -1)
    expect(Tabs.byId[4]?.pinned).toBe(true)
  })
})
