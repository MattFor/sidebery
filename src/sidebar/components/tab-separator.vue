<template lang="pug">
//- fork: a named separator row; it folds its group. As a container's head it is the top of a box
.TabSep(
  :data-folded="!!folded"
  :data-box="!!box"
  :data-colored="!!color"
  :data-drop-sep="DnD.reactive.dstSepId === tabId && DnD.reactive.dstSepAt === i"
  :title="name || ''"
  :style="{ '--sep-x': x ?? 0, '--box-in': Math.max(0, (boxes?.length ?? 0) - 1), '--box-ends': Math.max(0, (ends ?? 0) - 1), '--sep-color': color }"
  :draggable="!editing"
  @dragstart="onDragStart"
  @mousedown="onMouseDown"
  @mouseup="onMouseUp"
  @contextmenu.stop.prevent="onCtxMenu"
  @dblclick.stop.prevent)
  .sep-box(
    v-for="(b, k) in boxes"
    :key="k"
    :data-pos="b.pos"
    :style="{ '--box-x': b.x, '--box-o': b.o, '--box-d': b.d, '--box-c': b.c }")
  svg.sep-exp: use(href="#icon_expand")
  input.sep-input(
    v-if="editing"
    ref="inputEl"
    :value="name"
    :maxlength="Tabs.SEP_NAME_MAX"
    :placeholder="box ? translate('menu.box.rename') : ''"
    autocomplete="off"
    spellcheck="false"
    tabindex="-1"
    @mousedown.stop
    @mouseup.stop
    @blur="commit(true)"
    @keydown.stop="onKeyDown")
  .sep-name(v-else-if="name") {{name}}
  .sep-line(v-if="!box")
  .sep-space(v-else)
  .sep-count(v-if="Settings.state.tabsSepsCount && folded && count") {{count}}
</template>

<script lang="ts" setup>
import { computed, nextTick, useTemplateRef, watch } from 'vue'
import { translate } from 'src/dict'
import * as Tabs from 'src/services/tabs.fg'
import * as Settings from 'src/services/settings'
import * as Menu from 'src/services/menu.fg'
import * as Selection from 'src/services/selection.fg'
import * as DnD from 'src/services/drag-and-drop.fg'
import * as Sidebar from 'src/services/sidebar.fg'
import * as Windows from 'src/services/windows.fg'
import { colorOpts } from 'src/services/menu.fg.options.tabs'
import { DragType, DropType } from 'src/enums'
import type { DragInfo, DragItem, Tab } from 'src/types'

// The row keeps its place while its head goes from tab to tab: tabId and i can change
const props = defineProps<{
  tabId: ID
  /** which of the tab's heads this row is */
  i: number
  /** the row's key: the same while its head lives */
  rowKey?: string
  name?: string
  folded?: boolean
  count?: number
  box?: boolean
  x?: number
  boxes?: Tabs.SepBox[]
  ends?: number
  /** its group's color, as CSS */
  color?: string
}>()
const inputEl = useTemplateRef('inputEl')
const editing = computed(() => !!props.rowKey && Tabs.sepEdit.key === props.rowKey)
let pressed = false

watch(
  editing,
  on => {
    if (!on) return
    nextTick(() => {
      inputEl.value?.focus()
      inputEl.value?.select()
    })
  },
  { immediate: true }
)

// A middle press goes on to the sidebar, so a middle drag that ends here still ends
function onMouseDown(e: MouseEvent): void {
  if (e.button === 1) return
  e.stopPropagation()
  // a press that ends the edit of the name does not fold
  pressed = e.button === 0 && !editing.value
}

function onMouseUp(e: MouseEvent): void {
  if (e.button === 1) return
  e.stopPropagation()
  if (e.button !== 0 || !pressed || editing.value) return
  pressed = false
  const tab = Tabs.byId[props.tabId]
  if (tab) Tabs.foldSep(tab, props.i, !props.folded)
}

// A drag of the row drags every tab of its group, folded or open, as tab.vue drags tabs
function onDragStart(e: DragEvent): void {
  e.stopPropagation()
  pressed = false
  const tab = Tabs.byId[props.tabId]
  const members = tab ? Tabs.sepGroupTabs(tab, props.i) : []
  const first = members[0]
  if (!first || editing.value) {
    e.preventDefault()
    return
  }
  Menu.close()
  Selection.resetSelection()
  Selection.selectTabs(members.map(t => t.id))
  Sidebar.updateBounds()

  // a pinned tab goes without its section, a normal one with its branch
  const ids = new Set(members.map(t => t.id))
  const items: DragItem[] = []
  const uris: string[] = []
  for (const t of Tabs.list) {
    const inBranch = Settings.state.tabsTree && !first.pinned && ids.has(t.parentId)
    if (!inBranch && !ids.has(t.id)) continue
    ids.add(t.id)
    uris.push(t.url)
    items.push({
      id: t.id,
      url: t.url,
      title: t.title,
      parentId: t.parentId,
      container: t.cookieStoreId,
      customTitle: t.customTitle,
      customColor: t.customColor,
      folded: t.folded,
    })
  }
  const info: DragInfo = {
    type: DragType.Tabs,
    items,
    windowId: Windows.id,
    incognito: Windows.incognito,
    panelId: first.panelId,
    pinnedTabs: first.pinned,
    x: e.clientX,
    y: e.clientY,
  }
  DnD.broadcastDragInfo(info)
  DnD.start(info, DropType.Tabs)
  if (!e.dataTransfer) return
  e.dataTransfer.setData('application/x-sidebery-dnd', JSON.stringify(info))
  if (Settings.state.dndOutside === 'data' ? !e.altKey : e.altKey) {
    e.dataTransfer.setData('text/uri-list', uris.join('\r\n'))
    e.dataTransfer.setData('text/plain', uris.join('\r\n'))
  }
  const img = document.getElementById('drag_image')
  if (img) e.dataTransfer.setDragImage(img, -3, -3)
  e.dataTransfer.effectAllowed = 'copyMove'
}

function onCtxMenu(e: MouseEvent): void {
  const tab = Tabs.byId[props.tabId]
  if (!tab) return
  const { box, i, rowKey } = props
  const unload = !!tab.seps?.[i]?.unload
  // its head may be on another tab by the time an entry is chosen
  const now = (act: (tab: Tab, i: number) => void) => () => {
    const t = Tabs.byId[props.tabId]
    if (t && props.rowKey === rowKey) act(t, props.i)
  }
  // the entries are for this row, not for selected tabs
  Selection.resetSelection()
  Menu.openOptions(
    [
      {
        label: translate(box ? 'menu.box.rename' : 'menu.sep.rename'),
        icon: 'icon_edit',
        onClick: now(Tabs.editSep),
      },
      {
        label: translate('menu.tab.sep_add'),
        icon: 'icon_edit',
        inactive: !Tabs.canAddSep(tab, i),
        onClick: now(Tabs.addSep),
      },
      {
        label: translate('menu.sep.color'),
        icon: 'icon_dropper',
        sub: colorOpts(
          tab.seps?.[i]?.color ?? 'toolbar',
          color => now((t, k) => Tabs.colorSep(t, k, color))(),
          now(Tabs.pickSepColor)
        ),
      },
      {
        label: translate(unload ? 'menu.sep.keep_loaded' : 'menu.sep.unload'),
        icon: 'icon_discard',
        onClick: now((t, k) => Tabs.setSepUnload(t, k, !unload)),
      },
      {
        label: translate(box ? 'menu.box.remove' : 'menu.sep.remove'),
        icon: 'icon_remove',
        onClick: now(Tabs.removeSep),
      },
    ],
    e.clientX,
    e.clientY
  )
}

function commit(save: boolean): void {
  if (!editing.value) return
  Tabs.sepEdit.key = ''
  const tab = Tabs.byId[props.tabId]
  if (save && tab && inputEl.value) Tabs.renameSep(tab, props.i, inputEl.value.value.trim())
}

function onKeyDown(e: KeyboardEvent): void {
  if (e.key === 'Enter') {
    e.preventDefault()
    commit(true)
  } else if (e.key === 'Escape') {
    e.preventDefault()
    commit(false)
  }
}
</script>
