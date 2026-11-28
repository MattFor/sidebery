// Fork addition (MattFor/sidebery-fold-api): another extension can ask which branches of this
// window are folded and fold or expand one. Stock Sidebery has no door for other extensions yet
// (issue #616); this file and its one call in sidebar.ts go away when it has.
import * as Tabs from 'src/services/tabs.fg'
import * as Windows from 'src/services/windows.fg'

interface FoldMessage {
  type?: unknown
  windowId?: unknown
  tabId?: unknown
  folded?: unknown
}

type ExternalListener = (msg: FoldMessage | null) => Promise<unknown> | undefined

export function setupExternalFolds(): void {
  const runtime = browser.runtime as unknown as {
    onMessageExternal: { addListener: (fn: ExternalListener) => void }
  }

  // Not answering leaves the question to the sidebar of the window that owns the tab.
  runtime.onMessageExternal.addListener(msg => {
    if (!msg || !Tabs.ready) return

    if (msg.type === 'sidebery-folds' && msg.windowId === Windows.id) {
      return Promise.resolve(Tabs.list.filter(t => t.folded).map(t => t.id))
    }

    if (
      msg.type === 'sidebery-fold' &&
      typeof msg.tabId === 'number' &&
      typeof msg.folded === 'boolean'
    ) {
      const tab = Tabs.byId[msg.tabId]
      if (!tab) return
      if (msg.folded && tab.isParent && !tab.folded) Tabs.foldTabsBranch(tab.id)
      if (!msg.folded && tab.folded) Tabs.expTabsBranch(tab.id, true, true)
      return Promise.resolve(tab.folded === msg.folded)
    }
  })
}
