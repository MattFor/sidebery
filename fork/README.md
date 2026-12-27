# The door

This fork is Sidebery with a door for other extensions. Another extension can read a window's tree
(parents, folded branches, custom colors and titles), lay its tabs out in place, fold, color and
rename tabs, and hear when any of that changes. Stock Sidebery has no way in for other extensions
yet ([#616](https://github.com/mbnuqw/sidebery/issues/616)). When it has one, this fork is retired.

The addition is `src/services/folds.external.fg.ts`, its calls in `src/sidebar/sidebar.ts` and
`src/services/settings.fg.ts`, one line in `_saveTabData` (`src/services/tabs.fg.ts`) that sends
the change notice, and the `externalTreeApi` setting.
The fork also installs its updates at once (`src/bg/background.ts`) where Sidebery waits for a
browser restart. It also rebuilds its tab list when tabs were moved or pinned while it checked new
tabs for a session restore (`src/services/tabs.fg.handlers.ts`). Sidebery drops those events, and
its list then shows another order than the browser.

The sidebar keeps its own tab list and changes it before the browser answers. In this fork the
changes of the tab order take turns, and a failed one does not block the next (`AsyncQueue` in
`src/utils.ts`, `inTurn` in `src/services/tabs.fg.move.ts`). When the tabs are quiet for 0.4 s, the
list is compared with the browser and follows it where they differ (`src/services/tabs.fg.follow.ts`).
A tab that lands inside a branch joins it, and the branches beside it keep their shape
(`updateTabsTree` in `src/services/tabs.fg.ts`).

Pinned tabs can also act as foldable tree parents when tabs tree is enabled and pinned auto-grouping
is off. A fold never loads a page: when the parent is unloaded, the tab in front stays in front.
Tabs opened from a pinned tab attach under it and persist their fold state. Fold or expand a
pinned branch with its toggle, the collapse menu item, shortcuts, or the fold door. Drag a tab onto
the middle of a pinned tab to put it under that tab; a drop on its edge still pins the tab beside it.
When pinned tabs show as a list with titles, a pinned tab's branch is drawn under it there, indented.
In that list a pinned tab can go under another pinned tab the same way: dropped on its middle, it
becomes a normal tab in that branch and keeps its own children. A tab dragged out of a branch lands
where it is dropped: beside a branch row it stays in that branch, on the edge of a pinned tab it is
pinned there. The list's rows fade in and slide as the tab list's rows do.

Every tab list can also hold named separators and containers: the pinned list, a branch and the
panel, at any level. A separator is a named line above a tab. It groups that tab and the tabs after
it on the same level, each with its branch, up to the next separator or the end of the container
it is in. A container is a framed box around exactly the tabs it holds. Add a separator with "Add
separator above" in a tab's menu.

Select one tab or more and choose "Put in a container" to box them. Tabs of one level that are
apart move together under the first one. Tabs of several branches or sections are framed where
they are, each with its whole branch, and nothing moves. A selection that runs from the pinned list
into the panel gets a container in each list, and the name typed for one goes on the other. A
shift-click range from a section row into the panel, or back, follows the rows as drawn.
Containers nest: a box made inside a box stays inside it, and a box made around one holds it. A
box made across the edge of another takes the tabs it covers out of that one. A separator between
the tabs of a new box stays inside it.
"Take out of container" in a tab's menu removes the tab from the innermost box around it.

Click a separator or a container's head to fold or open it. Right-click it to rename or remove it,
or to add a separator above it. Drag its head to move all its tabs. Drop tabs on its head, or on
the top edge of its first tab, to put them first in it; a folded one stays folded. The top edge of
the head itself drops before the group. Drop a tab on the lower edge of a container's last tab to
make it the last one. A separator or container moved whole, to the pinned list, a section or the
panel, keeps its line or frame. A separator's line there takes in the tabs below it, up to the
next separator. When the first or last tab of a group closes or is dragged away, the group stays:
the tab beside it inside the group takes over its mark.
When a parent closes and its children move up, they take its place in its groups. A closed tab that
is reopened in its place takes its marks back. A pinned tab reopened that way takes back its
section rows still at the top of the panel. A reopened tab that is active opens the folded group
it lands in. A duplicate of a container's last tab lands inside the container.

While you drag, a line shows a drop between tabs. A frame shows the tab that the tabs go under, or
the separator or container that takes them. The top and the bottom third of a tab drop between
tabs, and its middle nests.

Tabs and panels take any color, not only the eight presets. "Custom color…" at the end of a tab's
"Set color" menu opens the system color picker; the tab keeps the color picked as `#rrggbb`. The
color row of a panel's settings ends with the same choice. The door reads and sets these colors
like the named ones. Firefox's own container colors stay the browser's eight. A bookmark made from
a tab with a custom color carries no color mark.

A separator or container can have its own color: right-click its head and choose "Set color". Its
name, arrow, line and frame take the color. Its tabs, with their branches, that have no color or
had the group's old color take the new one; tabs with another color keep theirs. A tab dragged or
moved into a group it was not in takes the color of the innermost such group that has one. A tab
moved within its group, or a group moved whole, keeps its colors. A color set by another extension
goes to the group only. The color can show in the text, in the outline or in both.

Trees do the same while "Inherit custom color in the child tabs" is on. A color set on a parent goes
to the tabs under it that have no color or had the parent's old one. "None" takes the color off the
parent only.

"Unload tabs while folded" in a head's menu unloads the tabs of that group a while after it is
folded, with their branches. A tab that is active, plays sound or was used within the delay stays
loaded. Opening the group starts the delay again. Each browser keeps this choice for itself: Tab
Mirror does not carry it.

A middle click that unloads closes a tab that is unloaded already, one tab or a selection.

A middle click on a tab in a container of the pinned list does what it does on a pinned tab, by
default unload it. This holds for a pinned tab with child tabs and for the child tabs too. Outside a
container, a pinned tab with child tabs follows the general middle click, like a parent.

Turn on "Use multi-selection when closing or unloading tabs with middle-click" to mark several tabs
with a middle-button drag, in the pinned list too when it shows branches. The drag does what a middle
click does on the tab it starts on, with Ctrl or Shift held too. A drag that unloads takes every tab
it goes over. It closes them only when all of them are unloaded already. A drag that closes leaves
out the tabs that a middle click does not close. A middle click on a selected tab acts on the whole
selection.

"Sort tabs into groups" in a panel's menu, and "Sort into groups" in a tab's menu, put loose tabs
under the tabs that hold their site. A loose tab is a top-level tab of the panel that is in no
separator or container. Each tab in a group is a home for the sites of its branch. A loose tab goes
last under the home that holds its site, preferring a home of that site itself, else its domain
(`docs.github.com` goes where `github.com` is). Its branch goes with it, and it takes the home's
color as any tab put under a parent does. A site that two homes hold alike stays where it is.
Nothing moves by itself.

## Settings

The fork adds ten options to the settings page. The seven switches are on by default, which is the
behaviour described above.

- General, "Let other extensions read and arrange the tab tree". Off, the door is closed: the
  sidebar answers no message from another extension and sends no change notice. Tab Mirror needs it.
- Tabs, Pinned tabs, "Open tabs from a pinned tab as its children". Off, a link opened from a pinned
  tab is placed as in stock Sidebery. "Pin as section", a drop on a pinned tab and "New child tab"
  still nest.
- Tabs, Separators and containers, "Open a folded separator or container when a tab in it is
  activated". Off, a folded group opens only on a click on its head or from another extension.
  A drop or a move into a folded group never opens it.
- Tabs, Separators and containers, "Show the count of hidden tabs on a folded separator or
  container".
- Tabs, Separators and containers, "Ask for a name when a separator or container is made". Off, a
  new head has no name until you choose "Rename" in its menu.
- Tabs, Separators and containers, "Give a tab put in a separator or container the color of that
  group". Off, a group still gets a color and shows it, and no tab changes color with it.
- Tabs, Separators and containers, "Where a separator or container shows its color": text and
  outline (the default), text, or outline. Text is the name, arrow and count; outline is the frame
  of a container and the line of a separator.
- Tabs, Separators and containers, "Minutes until a folded separator or container unloads its
  tabs". The default is 10. It counts only for groups with "Unload tabs while folded" on.
- Tabs, Tree, "Unload folded tabs" (an option of stock Sidebery, off by default). Here it also
  reaches branches that were folded before a restart. It leaves alone a tab that plays sound or was
  used within the delay, and unloads it later.
- Mouse, Tabs, "Use the pinned tab action in containers of the pinned list". Off, a pinned tab with
  child tabs, and its child tabs, follow the general middle click there as everywhere.
- Drag and Drop, "Part of a tab, at its top and its bottom, where a drop goes between tabs (%)".
  The default is 33, the range is 10 to 45, and stock Sidebery uses 25. A higher value makes it
  easier to drop between tabs and harder to nest.

A tab that closes does not hand over to a tab in a folded separator or container, as long as
another tab is left. In "previously active" mode this follows the "Ignore folded tabs" option.

The look of separators, containers, the pinned list and the drag marks comes from these variables.
The styles editor lists them under Tabs, and a value set there replaces the default.

| Variable                        | Default                                                    | What it sets                                             |
|---------------------------------|------------------------------------------------------------|----------------------------------------------------------|
| `--tabs-sep-height`             | `22px`                                                     | Height of a separator row, without the gap above it      |
| `--tabs-sep-gap`                | `2px`                                                      | Gap above a separator                                    |
| `--tabs-box-gap`                | `3px`                                                      | Gap above a container head                               |
| `--tabs-sep-font-size`          | `0.8125rem`                                                | Name and count; the font family comes from `--tabs-font` |
| `--tabs-box-font-weight`        | `600`                                                      | Container name                                           |
| `--tabs-sep-fg`                 | `var(--frame-fg)`                                          | Name, arrow, count and line                              |
| `--tabs-sep-line-opacity`       | `.16` dark, `.3` light                                     | Separator line, in the pinned list and in the panel      |
| `--tabs-box-border`             | `color-mix(in srgb, var(--frame-fg) 22%, transparent)`     | Container frame                                          |
| `--tabs-box-bg`                 | `color-mix(in srgb, var(--frame-fg) 4%, transparent)`      | Container fill                                           |
| `--tabs-box-inset`              | `4px`                                                      | Inset for each container inside another                  |
| `--tabs-box-end-gap`            | `3px`                                                      | Step for each container that ends on a row               |
| `--tabs-pinned-list-max-height` | `80%`                                                      | Height of the pinned list before it scrolls              |
| `--tabs-drop-fg`                | `var(--s-accent, var(--frame-el-overlay-selected-border))` | Drag marks: the line between tabs and the frame          |
| `--tabs-drop-bg`                | `color-mix(in srgb, var(--tabs-drop-fg) 16%, transparent)` | Fill of the frame                                        |
| `--tabs-drop-line`              | `3px`                                                      | Thickness of the line and of the frame                   |

Custom CSS that sets the older names `--sep-gap`, `--box-pad`, `--sep-box-border` or `--sep-box-bg`
on a separator row or a container still works there. `--sep-opacity` sets only the line under the
pinned list; a separator line takes `--tabs-sep-line-opacity`.

## Usage

From another extension, with Sidebery's own id (`{3c078156-979c-498b-8990-85f7987dd929}`):

```js
// every tab of the window in order: [{ id, parentId, pinned, folded, color, title, seps, sepEnds }]
// (parentId -1 for none; color and title null when not set)
// seps: the separators and containers that start on the tab, outermost first:
//   [{ name, folded, box, color }], name '' for none, box true for a container, false for a
//   separator, color a color name or #rrggbb, null for none; unload: true, read only, on a group
//   that unloads its tabs while folded
// sepEnds: how many containers end on the tab; each end closes the innermost open container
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

// custom color and title, the groups that start on a tab, the containers that end on it;
// null clears, a missing key leaves it as it is; a tab starts or ends 16 groups at most.
// A head without a color key keeps the color of the head in its place when name and kind match.
await browser.runtime.sendMessage(SIDEBERY, { type: 'sidebery-set', tabId, color: 'red', title: 'Docs' })
await browser.runtime.sendMessage(SIDEBERY, {
  type: 'sidebery-set',
  tabId,
  seps: [{ name: 'Work', box: true }, { name: 'Dev', box: false, folded: true }],
})
await browser.runtime.sendMessage(SIDEBERY, { type: 'sidebery-set', tabId: lastId, sepEnds: 1 })

// ids of the tabs that head a folded branch (older form of sidebery-tree)
await browser.runtime.sendMessage(SIDEBERY, { type: 'sidebery-folds', windowId })
```

An extension that asked for `sidebery-tree` then gets `{ type: 'sidebery-changed', windowId }` in its
`runtime.onMessageExternal` whenever a tab's parent, fold, panel, color, title, separator or container changes there. The
notices stop when one cannot be delivered; ask for the tree again to get them back.

Only a window whose Sidebery sidebar is open answers. A tab without children cannot be folded. A
pinned tab can head a branch but is never in one.

The door does not repair marks. A container head that no end closes is drawn as a separator, and
an end with no open container is not drawn. A caller that moves a tab with `sidebery-arrange` also
sets the marks it wants: the marks stay on their tabs.

The keys of the older door still work: `sep`, `sepFolded` and `sepEnd` in a tree answer describe
the outermost group of a tab, and `sidebery-set` takes `sep` (`null` removes every group that starts
on the tab), `sepFolded` and a boolean `sepEnd`. A head set that way has no kind: it is a container
when an end follows before the next head on its level.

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

That lists the commits of the release and asks. Answer `y` to merge it: the script runs the tests,
builds, runs the package in a browser, tags and pushes. CI publishes the package, and every browser
running the fork installs it at its next update check. Without a terminal, the script stops before
the merge.

### Testing

`npm test` runs the unit tests. `src/services/tabs.fg.follow.test.ts` holds a simulated browser that
answers late and sends events, with random changes from both sides.

`fork/smoke/run ADDON` starts four throwaway headless browsers with a full sidebar and makes random
gestures in them: drags, folds, selections, new tabs, and changes by another extension. After each
step it compares the sidebar's list, the browser, the saved data and the rows on screen. It takes
about a minute and needs Waterfox, or the browser named in `BROWSER_BIN`. To repeat a failure:

```sh
TRACE=40 node fork/smoke/fuzz.mjs addon SEED
```

`fork/update` publishes nothing when one of these fails.

### Going back to stock Sidebery

Remove the extension and install Sidebery from the store, or wait for a store version higher than
the fork's and install that file over it.
