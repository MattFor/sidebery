<template lang="pug">
.PinnedTabsBar(
  ref="rootEl"
  tabindex="-1"
  :data-empty="pinnedTabs.length === 0"
  :data-dnd-end="dropToEnd"
  data-dnd-type="pinned-bar"
  :data-dnd-id="panel?.id ?? NOID"
  @wheel="onWheel"
  @drop="DnD.onPinnedBarDrop")
  //- A branch row's indent strip is part of that row as a drop target
  template(v-for="row in rows" :key="row.key ?? row.id")
    //- A drop at a group's first tab goes under the separator only when it was aimed there,
    //- otherwise it ends the group above
    .sep-row(
      v-if="row.kind === 'sep'"
      data-dnd-type="separator"
      :data-dnd-id="row.id"
      :data-dnd-sep="row.i"
      :data-targeted="DnD.reactive.dstPin && dropId === row.id && DnD.reactive.dstSepId !== row.id && row.i === 0")
      TabSeparator(
        :tabId="row.id"
        :i="row.i ?? 0"
        :rowKey="row.key"
        :name="row.name"
        :folded="row.folded"
        :count="row.count"
        :box="row.box"
        :x="row.x"
        :boxes="row.boxes"
        :ends="row.ends"
        :color="row.color")
    div(
      v-else
      :class="row.kind === 'branch' ? 'branch-tab' : 'tab-wrapper'"
      :data-dnd-type="row.kind === 'branch' ? 'tab' : null"
      :data-dnd-id="row.kind === 'branch' ? row.id : null"
      :data-targeted="DnD.reactive.dstPin && dropId === row.id && DnD.reactive.dstEndId === NOID && !row.first"
      :data-drop-end="DnD.reactive.dstEndId === row.id"
      :data-drop-edge="DnD.reactive.dstBarRowId === row.id && DnD.reactive.dstSepId !== row.id ? DnD.reactive.dstBarEdge : ''"
      :data-drop-inside="DnD.reactive.dstInPinned && DnD.reactive.dstParentId === row.id")
      Tab(:tabId="row.id" :boxes="row.boxes" :ends="row.ends")
</template>

<script lang="ts" setup>
import { computed, onBeforeUpdate, onUpdated, useTemplateRef } from 'vue'
import type * as T from 'src/types'
import * as E from 'src/enums'
import * as Settings from 'src/services/settings'
import * as Sidebar from 'src/services/sidebar.fg'
import * as Tabs from 'src/services/tabs.fg'
import * as Mouse from 'src/services/mouse.fg'
import * as DnD from 'src/services/drag-and-drop.fg'
import Tab from './tab.vue'
import TabSeparator from './tab-separator.vue'
import { NOID } from 'src/defaults'
import * as Utils from 'src/utils'

const props = defineProps<{ panel?: T.TabsPanel }>()
const pinnedTabs = computed(() => {
  if (props.panel) return props.panel.reactive.pinnedTabIds
  else return Tabs.reactive.pinnedIds
})
// The top bar shows the branches the active panel holds
const branches = computed<Record<ID, ID[]>>(() => {
  const panel = props.panel ?? Sidebar.panelsById[Sidebar.reactive.activePanelId]
  return Utils.isTabsPanel(panel) ? panel.reactive.pinnedBranches : {}
})
// Each pinned tab and then its branch, in one keyed list: a row that moves keeps its element;
// a separator above the tab that starts its group
const rows = computed(() => Tabs.pinnedRows(pinnedTabs.value, branches.value))
const dropId = computed(() => {
  const tab = Tabs.list[DnD.reactive.dstIndex]
  if (!tab || !tab.pinned || (props.panel && tab.panelId !== props.panel.id)) return NOID
  else return tab.id
})
const dropToEnd = computed(() => DnD.reactive.dstPin && dropId.value === NOID)

const onWheel = Mouse.getWheelDebouncer(E.WheelDirection.Vertical, (e: WheelEvent) => {
  if (
    Settings.state.pinnedTabsPosition !== 'panel' &&
    Settings.state.scrollThroughTabs !== 'none'
  ) {
    const globaly = (Settings.state.scrollThroughTabs === 'global') !== e.shiftKey
    const cyclic = Settings.state.scrollThroughTabsCyclic !== e.ctrlKey

    const globPin = Settings.state.scrollThroughTabsGlobPinIsolate ? true : undefined
    if (e.deltaY > 0) Tabs.switchTab(globaly, cyclic, 1, globPin)
    else if (e.deltaY < 0) Tabs.switchTab(globaly, cyclic, -1, globPin)
  }
})

// Where the list draws branches its rows animate as tab-list.vue's do: new rows fade in, moved rows slide
// What follows the rows slides with them: the bar keeps its old height and moves to the new one, so the
// panel under it follows, and the separator shifts back by the same amount
const rootEl = useTemplateRef('rootEl')
const animated = () => Tabs.ready && !!rootEl.value && Sidebar.pinnedBranchesInBar()
/**
 * Firefox can start the bar's height and separator transitions (main thread) a frame after the
 * rows' slides (compositor): the rows under the bar then dip and come back. Once a row slide has
 * started (both lists have updated by then), give them its start time.
 */
function alignWithSlides(bar: HTMLElement) {
  const own = bar
    .getAnimations({ subtree: true })
    .filter(a => (a.effect as KeyframeEffect)?.target === bar)
  queueMicrotask(() => {
    const slide = document.getAnimations().find(a => {
      const prop = (a as CSSTransition).transitionProperty
      const el = (a.effect as KeyframeEffect)?.target
      return (
        a.pending && (prop === 'transform' || prop === 'opacity') && !!el?.classList.contains('Tab')
      )
    })
    slide?.ready.then(() => {
      for (const a of own) if (a.playState === 'running') a.startTime = slide.startTime
    })
  })
}

let prevHeight = 0
let prevScrolls = false
let heightTimeout: number | undefined

onBeforeUpdate(() => {
  if (!animated()) return
  prevHeight = rootEl.value?.offsetHeight ?? 0
  prevScrolls = !!rootEl.value && rootEl.value.scrollHeight > rootEl.value.clientHeight
  for (const el of rootEl.value?.children ?? []) {
    ;(el as HTMLElement).__sdbr_prevOffsetTop = (el as HTMLElement).offsetTop
  }
})

onUpdated(() => {
  if (!animated()) return
  const added: HTMLElement[] = []
  const moved: HTMLElement[] = []
  for (const row of (rootEl.value?.children ?? []) as HTMLElement[]) {
    const el = row.firstElementChild as HTMLElement | null
    const prevTop = row.__sdbr_prevOffsetTop
    if (!el) continue
    if (prevTop === undefined) {
      added.push(el)
      el.style.transitionDuration = '0s'
      el.classList.add('-hidden')
    } else if (Settings.state.animations && prevTop !== row.offsetTop) {
      moved.push(el)
      el.style.transform = `translateY(${prevTop - row.offsetTop}px)`
      el.style.pointerEvents = 'none'
      el.style.transitionDuration = '0s'
    }
  }
  const bar = rootEl.value as HTMLElement
  bar.style.height = ''
  const dh = Settings.state.animations ? prevHeight - bar.offsetHeight : 0
  if (!added.length && !moved.length && !dh) return
  if (dh) {
    bar.style.height = `${prevHeight}px`
    // A growing bar holds more than its height meanwhile: a scrollbar would narrow every row
    if (!prevScrolls) bar.style.overflowY = 'hidden'
    bar.style.setProperty('--pinned-shift', `${dh}px`)
    bar.style.setProperty('--pinned-shift-dur', '0s')
  }

  document.body.offsetHeight // force reflow

  if (dh) {
    bar.style.height = `${prevHeight - dh}px`
    bar.style.removeProperty('--pinned-shift')
    bar.style.removeProperty('--pinned-shift-dur')
    clearTimeout(heightTimeout)
    heightTimeout = setTimeout(() => {
      bar.style.height = ''
      bar.style.overflowY = ''
    }, Sidebar.transitionDurNorm)
    alignWithSlides(bar)
  }
  for (const el of moved) {
    el.style.transform = ''
    el.style.pointerEvents = ''
    el.style.transitionDuration = ''
  }
  const delayStep = Math.trunc(Sidebar.transitionDurNorm / added.length / 2)
  let delay = 0
  for (const el of added) {
    el.style.transitionDuration = ''
    el.classList.remove('-hidden')
    if (added.length > 1) {
      el.style.transitionDelay = `${delay}ms`
      el.addEventListener('transitionend', () => (el.style.transitionDelay = ''), { once: true })
      delay += delayStep
    }
  }
})
</script>
