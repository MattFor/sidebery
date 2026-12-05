<template lang="pug">
//- fork: a named separator in the pinned list; it folds the pinned tabs below it up to the next one
.PinnedSep(
  :data-folded="tab.reactive.sepFolded"
  :title="tab.reactive.sep || ''"
  @mousedown="onMouseDown"
  @mouseup="onMouseUp"
  @contextmenu.stop.prevent="onCtxMenu"
  @dblclick.stop.prevent)
  svg.sep-exp: use(href="#icon_expand")
  input.sep-input(
    v-if="editing"
    ref="inputEl"
    :value="tab.sep"
    :maxlength="Tabs.SEP_NAME_MAX"
    autocomplete="off"
    spellcheck="false"
    tabindex="-1"
    @mousedown.stop
    @mouseup.stop
    @blur="commit(true)"
    @keydown.stop="onKeyDown")
  .sep-name(v-else-if="tab.reactive.sep") {{tab.reactive.sep}}
  .sep-line
  .sep-count(v-if="tab.reactive.sepFolded && count") {{count}}
</template>

<script lang="ts" setup>
import { computed, nextTick, useTemplateRef, watch } from 'vue'
import type { Tab } from 'src/types'
import { translate } from 'src/dict'
import * as Tabs from 'src/services/tabs.fg'
import * as Menu from 'src/services/menu.fg'
import { NOID } from 'src/defaults'

const props = defineProps<{ tabId: ID; count?: number }>()
const tab = Tabs.byId[props.tabId] as Tab
const inputEl = useTemplateRef('inputEl')
const editing = computed(() => Tabs.sepEdit.id === tab.id)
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
  pressed = e.button === 0
}

function onMouseUp(e: MouseEvent): void {
  if (e.button === 1) return
  e.stopPropagation()
  if (e.button !== 0 || !pressed || editing.value) return
  pressed = false
  Tabs.foldSep(tab, !tab.sepFolded)
}

function onCtxMenu(e: MouseEvent): void {
  Menu.openOptions(
    [
      {
        label: translate('menu.sep.rename'),
        icon: 'icon_edit',
        onClick: () => (Tabs.sepEdit.id = tab.id),
      },
      {
        label: translate('menu.sep.remove'),
        icon: 'icon_remove',
        onClick: () => Tabs.setSep(tab, undefined),
      },
    ],
    e.clientX,
    e.clientY
  )
}

function commit(save: boolean): void {
  if (Tabs.sepEdit.id !== tab.id) return
  Tabs.sepEdit.id = NOID
  if (save && inputEl.value) Tabs.setSep(tab, inputEl.value.value.trim(), tab.sepFolded)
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
