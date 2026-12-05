# The door

This fork is Sidebery with a door for other extensions. Another extension can read a window's tree
(parents, folded branches, custom colors and titles), lay its tabs out in place, fold, color and
rename tabs, and hear when any of that changes. Stock Sidebery has no way in for other extensions
yet ([#616](https://github.com/mbnuqw/sidebery/issues/616)). When it has one, this fork is retired.

The addition is `src/services/folds.external.fg.ts`, its call in `src/sidebar/sidebar.ts` and one
line in `_saveTabData` (`src/services/tabs.fg.ts`) that sends the change notice.
The fork also installs its updates at once (`src/bg/background.ts`) where Sidebery waits for a
browser restart. It also rebuilds its tab list when tabs were moved or pinned while it checked new
tabs for a session restore (`src/services/tabs.fg.handlers.ts`). Sidebery drops those events, and
its list then shows another order than the browser.

Pinned tabs can also act as foldable tree parents when tabs tree is enabled and pinned auto-grouping
is off. Tabs opened from a pinned tab attach under it and persist their fold state. Fold or expand a
pinned branch with its toggle, the collapse menu item, shortcuts, or the fold door. Drag a tab onto
the middle of a pinned tab to put it under that tab; a drop on its edge still pins the tab beside it.
When pinned tabs show as a list with titles, a pinned tab's branch is drawn under it there, indented.
In that list a pinned tab can go under another pinned tab the same way: dropped on its middle, it
becomes a normal tab in that branch and keeps its own children. A tab dragged out of a branch lands
where it is dropped: beside a branch row it stays in that branch, on the edge of a pinned tab it is
pinned there. The list's rows fade in and slide as the tab list's rows do.

Every tab list can also hold named separators and containers: the pinned list, a branch and the
panel, at any level. A separator is a named line above a tab. It groups that tab and the tabs after
it on the same level, each with its branch, up to the next separator. A container is a framed box
around exactly the tabs it holds. Add a separator with "Add separator above" in a tab's menu. Select
two or more tabs and choose "Put in a container" to box them. Tabs that are apart move together
under the first one.

Click a separator or a container's head to fold or open it. Right-click it to rename or remove it.
Drop tabs on its head to put them first in it. Drop a tab on the lower edge of a container's last
tab to make it the last one. When the first or last tab of a group closes or is dragged away, the
group stays: the tab beside it inside the group takes over its mark.

## Usage

From another extension, with Sidebery's own id (`{3c078156-979c-498b-8990-85f7987dd929}`):

```js
// every tab of the window in order: [{ id, parentId, folded, color, title, sep, sepFolded, sepEnd }]
// (parentId -1 for none; color, title and sep null when not set; sep is the name of the
// separator drawn above that tab, '' for one without a name; sepEnd marks the last tab
// of a container: the separator above it on the same level heads that container)
await browser.runtime.sendMessage(SIDEBERY, { type: 'sidebery-tree', windowId })

// put these tabs in this order under these parents, in place (nothing reloads);
// tabs not listed keep their parent and stay after the listed tab they follow now;
// resolves false, changing nothing, when the sidebar has not caught up with the browser within 1 s
await browser.runtime.sendMessage(SIDEBERY, {
  type: 'sidebery-arrange',
  windowId,
  tabs: [{ id: 5, parentId: -1 }, { id: 7, parentId: 5 }],
})

// fold or expand; resolves true when the branch is now in that state
await browser.runtime.sendMessage(SIDEBERY, { type: 'sidebery-fold', tabId, folded: true })

// custom color and title, the separator above a tab and its fold, a container's end;
// null clears, a missing key leaves it as it is
await browser.runtime.sendMessage(SIDEBERY, { type: 'sidebery-set', tabId, color: 'red', title: 'Docs' })
await browser.runtime.sendMessage(SIDEBERY, { type: 'sidebery-set', tabId, sep: 'Dev', sepFolded: true })
await browser.runtime.sendMessage(SIDEBERY, { type: 'sidebery-set', tabId: lastId, sepEnd: true })

// ids of the tabs that head a folded branch (older form of sidebery-tree)
await browser.runtime.sendMessage(SIDEBERY, { type: 'sidebery-folds', windowId })
```

An extension that asked for `sidebery-tree` then gets `{ type: 'sidebery-changed', windowId }` in its
`runtime.onMessageExternal` whenever a tab's parent, fold, panel, color, title, separator or container changes there. The
notices stop when one cannot be delivered; ask for the tree again to get them back.

Only a window whose Sidebery sidebar is open answers. A tab without children cannot be folded. A
pinned tab can head a branch but is never in one.

### Installing

From the newest release of this repo, open `sidebery-X.Y.Z-switch.xpi` in the browser. It has
Sidebery's id and the store's version number, so stock Sidebery lets it replace the store version in
place at once, with settings and tree kept. A build with a higher number would be held back until
the browser restarts and then dropped. The switch build then updates itself to the numbered fork
build. Neither is signed, so the browser must allow unsigned extensions (Waterfox, LibreWolf,
Developer Edition).

### Keeping it current

The fork carries its own update address, so the store never replaces it and it never gets a store
update by itself. When Sidebery has a new release:

```sh
fork/update
```

That merges the release, checks that it builds, tags and pushes. CI publishes the package, and every
browser running the fork installs it at its next update check.

### Going back to stock Sidebery

Remove the extension and install Sidebery from the store, or wait for a store version higher than
the fork's and install that file over it.
