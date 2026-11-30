# The fold door

This fork is Sidebery with one addition: another extension can ask which branches of a window are
folded, and fold or expand one. Stock Sidebery has no way in for other extensions yet
([#616](https://github.com/mbnuqw/sidebery/issues/616)). When it has one, this fork is retired.

The addition is `src/services/folds.external.fg.ts` and its one call in `src/sidebar/sidebar.ts`.
The fork also installs its updates at once (`src/bg/background.ts`) where Sidebery waits for a
browser restart.

Pinned tabs can also act as foldable tree parents when tabs tree is enabled and pinned auto-grouping
is off. Tabs opened from a pinned tab attach under it and persist their fold state. Fold or expand a
pinned branch with its toggle, the collapse menu item, shortcuts, or the fold door. Drag a tab onto
the middle of a pinned tab to put it under that tab; a drop on its edge still pins the tab beside it.
When pinned tabs show as a list with titles, a pinned tab's branch is drawn under it there, indented.
In that list a pinned tab can go under another pinned tab the same way: dropped on its middle, it
becomes a normal tab in that branch and keeps its own children. A tab dragged out of a branch lands
where it is dropped: beside a branch row it stays in that branch, on the edge of a pinned tab it is
pinned there. The list's rows fade in and slide as the tab list's rows do.

## Usage

From another extension, with Sidebery's own id (`{3c078156-979c-498b-8990-85f7987dd929}`):

```js
// ids of the tabs that head a folded branch in that window
await browser.runtime.sendMessage(SIDEBERY, { type: 'sidebery-folds', windowId })

// fold or expand; resolves true when the branch is now in that state
await browser.runtime.sendMessage(SIDEBERY, { type: 'sidebery-fold', tabId, folded: true })
```

Only a window whose Sidebery sidebar is open answers. A tab without children cannot be folded.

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
