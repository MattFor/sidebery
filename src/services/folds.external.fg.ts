// Fork addition (MattFor/sidebery): a door for other extensions. They can read a window's tree
// (parents, folds, custom colors and titles), lay its tabs out, fold, color and rename tabs, and
// hear when any of it changes. Stock Sidebery has no door for other extensions yet (issue #616);
// this file, its calls in sidebar.ts, tabs.fg.ts and settings.fg.ts and the externalTreeApi
// setting go away when it has.
import type * as T from 'src/types'
import * as Tabs from 'src/services/tabs.fg'
import * as Windows from 'src/services/windows.fg'
import * as Sidebar from 'src/services/sidebar.fg'
import * as Settings from 'src/services/settings'
import * as Utils from 'src/utils'
import { NOID } from 'src/defaults'

interface DoorMessage {
  type?: unknown
  windowId?: unknown
  tabId?: unknown
  folded?: unknown
  tabs?: unknown
  color?: unknown
  title?: unknown
  sep?: unknown
  sepFolded?: unknown
  sepEnd?: unknown
  seps?: unknown
  sepEnds?: unknown
}

type ExternalListener = (
  msg: DoorMessage | null,
  sender: { id?: string }
) => Promise<unknown> | undefined

interface ExternalEvent {
  addListener: (fn: ExternalListener) => void
  removeListener: (fn: ExternalListener) => void
}

// Extensions that read the tree hear about changes until a notice to them fails
const listeners = new Set<string>()
let noticeTimer: number | undefined

/** Called whenever a tab's parent, fold, panel, color or title is saved */
export function changed(): void {
  if (!Settings.state.externalTreeApi) return
  if (!listeners.size || noticeTimer !== undefined) return
  noticeTimer = setTimeout(() => {
    noticeTimer = undefined
    const send = browser.runtime.sendMessage as unknown as (
      id: string,
      msg: unknown
    ) => Promise<unknown>
    for (const id of listeners) {
      send(id, { type: 'sidebery-changed', windowId: Windows.id }).catch(() => listeners.delete(id))
    }
  }, 50)
}

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v)

function tree() {
  return Tabs.list.map(t => ({
    id: t.id,
    parentId: t.parentId,
    pinned: t.pinned,
    folded: t.folded,
    color: t.customColor ?? null,
    title: t.customTitle ?? null,
    seps: (t.seps ?? []).map(h => ({ ...h, folded: !!h.folded, color: h.color ?? null })),
    sepEnds: t.sepEnd ?? 0,
    // the form of door v4: the outermost head, and whether a container ends here
    sep: t.seps?.[0]?.name ?? null,
    sepFolded: !!t.seps?.[0]?.folded,
    sepEnd: !!t.sepEnd,
  }))
}

const headKey = (h: T.SepHead) => (h.box ? '{' : '<') + h.name
/** Groups that unload and lost their head to a caller: set on another tab next, they still do */
const unloadMoved = new Set<string>()

/**
 * A list of heads from another extension, or undefined when it is not one. A head with no color
 * key (door v5) keeps the color of the head in its place when name and kind match; null takes
 * the color away. Callers do not know about unloading: a head keeps that by itself.
 */
function headsFrom(v: unknown, was: T.SepHead[] = []): T.SepHead[] | undefined {
  if (v === null) return []
  if (!Array.isArray(v) || v.length > Tabs.SEP_DEPTH_MAX) return
  const heads: T.SepHead[] = []
  const list = v as { name?: unknown; folded?: unknown; box?: unknown; color?: unknown }[]
  for (const [k, h] of list.entries()) {
    if (!h || typeof h.name !== 'string' || h.name.length > Tabs.SEP_NAME_MAX) return
    if (h.folded !== undefined && typeof h.folded !== 'boolean') return
    if (h.box !== undefined && typeof h.box !== 'boolean') return
    if (h.color !== undefined && h.color !== null && !Tabs.sepColorOk(h.color)) return
    const head: T.SepHead = { name: h.name }
    if (h.folded) head.folded = true
    if (h.box !== undefined) head.box = h.box
    const old = was[k]
    const same = old && old.name === head.name && (old.box ?? head.box) === (head.box ?? old.box)
    const color = h.color === undefined ? (same ? old.color : undefined) : h.color
    if (typeof color === 'string') head.color = color
    // the head in its place, a renamed one too, else the group that moves here from another tab
    const renamed = old && was.length === list.length && !!old.box === !!head.box
    const inPlace = same || renamed ? old : undefined
    const elsewhere = () =>
      unloadMoved.delete(headKey(head)) ||
      (!!head.name &&
        Tabs.list.some(t => t.seps?.some(o => o.unload && headKey(o) === headKey(head))))
    if (inPlace ? inPlace.unload : elsewhere()) head.unload = true
    heads.push(head)
  }
  return heads
}

// Put the listed tabs in this order under these parents. A tab not listed keeps its parent and
// rides along after the listed tab it follows now.
// The sidebar has handled every tab the browser opened, moved or pinned
async function settled(): Promise<boolean> {
  const native = await browser.tabs.query({ windowId: Windows.id })
  return (
    native.length === Tabs.list.length &&
    native.every(t => Tabs.list[t.index]?.id === t.id && Tabs.list[t.index]?.pinned === t.pinned)
  )
}

async function arrange(raw: unknown): Promise<boolean> {
  if (!Array.isArray(raw)) return false
  // reordering the list before the sidebar handled what the browser did makes Sidebery read
  // its next move event as corrupt
  for (let i = 0; !(await settled()); i++) {
    if (i === 20) return false
    if (i === 0) Tabs.checkSync()
    await Utils.sleep(50)
  }
  if (raw.length > Tabs.list.length) return false
  const wanted = new Map<ID, ID>()
  for (const it of raw as { id?: unknown; parentId?: unknown }[]) {
    if (!isId(it?.id) || !isId(it.parentId) || !Tabs.byId[it.id] || wanted.has(it.id)) return false
    wanted.set(it.id, it.parentId)
  }

  const riders = new Map<ID, T.Tab[]>()
  let lead: ID = NOID
  for (const tab of Tabs.list) {
    if (wanted.has(tab.id)) lead = tab.id
    else riders.set(lead, [...(riders.get(lead) ?? []), tab])
  }
  const laid = [...(riders.get(NOID) ?? [])]
  for (const id of wanted.keys()) laid.push(Tabs.byId[id] as T.Tab, ...(riders.get(id) ?? []))
  // the browser keeps pinned tabs first whatever is asked
  const next = [...laid.filter(t => t.pinned), ...laid.filter(t => !t.pinned)]

  const reordered = next.some((t, i) => Tabs.list[i] !== t)
  const reparented: T.Tab[] = []
  for (const [id, parentId] of wanted) {
    const tab = Tabs.byId[id] as T.Tab
    const parent = parentId !== id ? Tabs.byId[parentId] : undefined
    const to = parent && !tab.pinned ? parent.id : NOID
    if (tab.parentId !== to) {
      tab.parentId = to
      reparented.push(tab)
    }
  }
  if (!reordered && !reparented.length) return true

  if (reordered) Tabs.list.splice(0, Tabs.list.length, ...next)
  Tabs.updateTabsIndexes()
  Tabs.updateTabsTree()
  Sidebar.recalcTabsPanels()
  Sidebar.recalcVisibleTabs()

  // a tab in front that ended up in a folded branch is shown, never switched away from
  const active = Tabs.byId[Tabs.activeId]
  for (let p = active && Tabs.byId[active.parentId]; p; p = Tabs.byId[p.parentId]) {
    if (p.folded) Tabs.expTabsBranch(p.id, true, true)
  }

  for (const tab of reparented) {
    const opener = tab.parentId === NOID ? tab.id : tab.parentId
    browser.tabs.update(tab.id, { openerTabId: opener }).catch(() => {})
  }
  for (const id of wanted.keys()) Tabs.saveTabData(id)
  Tabs.cacheTabsData()
  if (reordered) await Tabs.sortNativeTabs()
  if (Settings.state.hideFoldedTabs) Tabs.updateNativeTabsVisibility()
  return true
}

function set(msg: DoorMessage, tab: T.Tab): boolean {
  const { color, title, sep, sepFolded, sepEnd, sepEnds } = msg
  const heads = msg.seps === undefined ? undefined : headsFrom(msg.seps, tab.seps)
  const badColor =
    color !== undefined &&
    color !== null &&
    !(typeof color === 'string' && /^[\w#-]{1,32}$/.test(color))
  const badTitle =
    title !== undefined && title !== null && !(typeof title === 'string' && title.length <= 300)
  const badSep =
    (sep !== undefined &&
      sep !== null &&
      !(typeof sep === 'string' && sep.length <= Tabs.SEP_NAME_MAX)) ||
    (sepFolded !== undefined && typeof sepFolded !== 'boolean') ||
    (sepEnd !== undefined && sepEnd !== null && typeof sepEnd !== 'boolean') ||
    (msg.seps !== undefined && !heads) ||
    (sepEnds !== undefined && !(isId(sepEnds) && sepEnds >= 0 && sepEnds <= Tabs.SEP_DEPTH_MAX))
  if (badColor || badTitle || badSep) return false
  // a missing field leaves what is there
  if (heads) {
    const had = tab.seps?.filter(h => h.unload) ?? []
    if (heads.filter(h => h.unload).length < had.length) {
      for (const key of had.map(headKey)) {
        if (heads.some(h => headKey(h) === key)) continue
        unloadMoved.add(key)
        // a group that is gone for good leaves nothing to a later one of its name
        setTimeout(() => unloadMoved.delete(key), 10_000)
      }
    }
    Tabs.setSeps(tab, heads)
  } else if (sep !== undefined || sepFolded !== undefined) {
    // door v4: the one separator of a tab is its outermost head
    const rest = tab.seps?.slice(1) ?? []
    const was = tab.seps?.[0]
    if (sep === null) Tabs.setSeps(tab, undefined)
    else if (sep !== undefined || was) {
      const head: T.SepHead = { ...was, name: (sep as string | undefined) ?? was?.name ?? '' }
      if (sepFolded !== undefined) head.folded = (sepFolded as boolean) || undefined
      Tabs.setSeps(tab, [head, ...rest])
    }
  }
  if (sepEnds !== undefined) Tabs.setSepEnd(tab, sepEnds as number)
  else if (sepEnd !== undefined && !!sepEnd !== !!tab.sepEnd) Tabs.setSepEnd(tab, sepEnd ? 1 : 0)
  if (color !== undefined && (color ?? undefined) !== tab.customColor) {
    Tabs.setCustomColor([tab.id], (color as string | null) ?? 'toolbar')
  }
  if (title !== undefined && ((title as string | null) || undefined) !== tab.customTitle) {
    tab.customTitle = (title as string | null) || undefined
    Tabs.renderTitle(tab)
    Tabs.saveTabData(tab.id)
    Tabs.cacheTabsData()
  }
  return true
}

// Not answering leaves the question to the sidebar of the window that owns the tab.
const onMessage: ExternalListener = (msg, sender) => {
  if (!Settings.state.externalTreeApi) return
  if (!msg || !Tabs.ready) return

  if (msg.windowId === Windows.id) {
    if (msg.type === 'sidebery-tree') {
      if (sender.id) listeners.add(sender.id)
      return Promise.resolve(tree())
    }
    if (msg.type === 'sidebery-folds') {
      return Promise.resolve(Tabs.list.filter(t => t.folded).map(t => t.id))
    }
    if (msg.type === 'sidebery-arrange') return arrange(msg.tabs)
  }

  const tab = isId(msg.tabId) ? Tabs.byId[msg.tabId] : undefined
  if (!tab) return

  if (msg.type === 'sidebery-fold' && typeof msg.folded === 'boolean') {
    if (msg.folded && tab.isParent && !tab.folded) Tabs.foldTabsBranch(tab.id)
    if (!msg.folded && tab.folded) Tabs.expTabsBranch(tab.id, true, true)
    return Promise.resolve(tab.folded === msg.folded)
  }

  if (msg.type === 'sidebery-set') return Promise.resolve(set(msg, tab))
}

/**
 * Open or close the door as the setting says; run again when it changes. A closed door has no
 * listener at all, so a caller gets the same error as from stock Sidebery.
 */
export function setupExternalFolds(): void {
  const event = (browser.runtime as unknown as { onMessageExternal: ExternalEvent })
    .onMessageExternal
  if (Settings.state.externalTreeApi) {
    // the browser adds a listener only once
    event.addListener(onMessage)
    return
  }
  event.removeListener(onMessage)
  listeners.clear()
  clearTimeout(noticeTimer)
  noticeTimer = undefined
}
