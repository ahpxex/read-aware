# ReadAware Plugins

What a plugin is, what it can do, and what holds it in. This guide says how things
work and why. The exact signatures, limits and error codes are in the types and their
comments, and this guide does not repeat them:

| For | Look in |
| --- | --- |
| Every function, type and limit | [`packages/plugin-types/src/index.ts`](../../packages/plugin-types/src/index.ts), the public contract |
| IDs, versions and permissions | [`capabilities.ts`](../../packages/core/src/capabilities.ts) and [`domains.ts`](../../packages/core/src/domains.ts) in `packages/core/src` |
| The same, to read | the plugin guide on the site, generated from the contract (`bun run docs:generate` in `apps/landing`) |
| Budgets of messages and the network | [Resource limits](./resource-limits.md) |
| Work that runs later | [Deferred tasks](./plugin-deferred-tasks.md) |
| Writing a plugin for the marketplace | `AGENTS.md` and `template/` in the `readaware-plugins` repository |

Until January 2027 this file was a log of how each function was built and accepted. That
text is in the file's Git history.

## The Model

The app stays small, and features are plugins on building blocks that are open to all
of them. A feature that not every reader needs starts as a plugin in the marketplace, not
in the app.

What a plugin can use comes in three families:

| Family | Answers | Examples |
| --- | --- | --- |
| **Domains** | What does ReadAware already own? | books, reading, notes, conversations, settings, memory, reminders |
| **Contributions** | What does the plugin add to a place of the app? | an action on selected words, a block on the book's page, a voice, a theme, an Agent tool |
| **Services** | What must the host do for it? | storage, network, a model, files, folders, schedules |

To find the family of a need, ask those questions in order. Reading the chosen theme is the
settings domain; supplying a theme is a contribution. Going to a chapter is the reading
domain; an action on selected words is a contribution; calling a website is a service.

The families share one registry, one way to ask for permission and one way to state
versions, but they are not one generic `invoke(name, args)`: what owns the data, how long a
thing lives and who may use it differ.

The host never names an installed plugin. What the first-party plugins can do, any plugin
can do, except for the two permissions [only built-in plugins hold](#permissions).

### Where Blocks Come From

The measure is a Minecraft mod: it changes, replaces and builds on what is there, and on other
mods. That does not come from a longer list of what a plugin may do. Listing uses is guessing.
It gave the contract about 150 functions in September 2026 that no plugin ever called, and every
list will miss the next thing somebody wants to build.

So the blocks are not thought up for plugins. They are found by **taking our own pages apart**:

> A page of ours is built only from what a plugin gets. What it cannot be built with is a missing
> block. What it does not use stays closed.

The library page is built this way since January 2027 ([Blocks](#blocks)). The rest of the app is not, and that
is why plugins are less free than they should be. Our own features do not go through the plugins' door:

- The shelf's groupings are a constant (`GROUPS` in `features/shelf/lib/shelf-view.ts`), its orders
  a `switch`. A plugin's groupings are appended beside them, and a plugin cannot add an order at all.
- Four places group things, each with code of its own: the shelf, the notes page, the notes of a
  book and the list of conversations. Eight components draw a book's cover.
- What can be done to a note depends on the menu it is met in, not on its being a note: five
  things in the book, two on the notes page.
- A plugin's [views](#views) are made of controls. None of their blocks is a book or a note.

The [contribution points](#contributions) below are therefore a list of places, made one at a time.
They work and plugins rely on them, but no more are added that way. They are to be replaced by
the two structures below.

### One Tree, One Graph

*Settled in January 2027. Built for the library page: adding a block, replacing the covers or the page, and the
page's scope ([Blocks](#blocks)). Moving and hiding a node of ours, and everything new in the graph, is not built.*

The interface is a **tree**. The app is its root, a page is a node, and so are the wall of covers, one
book in it, its cover and the words under the cover. A node has one parent and a name.

What the reader has is a **graph**: books, authors, chapters, passages, notes, conversations, words, and
what links them. A thing can be linked to any number of others. Every node of the tree draws things of the
graph, and the same thing can be drawn by many nodes.

A plugin does two kinds of work, and there is no third:

| To the tree | To the graph |
| --- | --- |
| **add** a node on any side of another, or a whole page | a **kind** of thing: a saved word, a person, a feed |
| **replace** a node with one of its own | a **field** of a thing: the time a book still takes |
| **move** a node | a **link** between things: this note is about that person |
| **hide** a node | an **action** on a thing: turn a note into a picture |

Two more things hang on the tree. Each page has a **scope**, what it is looking at: the search, the
filter, the order, the selection, the place turned to. Every node under the page reads and changes it, so a
list that someone else drew follows a filter it has never heard of. Events are heard [after they have
happened](#acting-when-something-happens), with three exceptions.

The rules:

- **The tree is split as far as things have a name of their own**, and no further: a book's cover and the
  words under it are nodes, a line or a gap is not.
- **Names do not change.** A plugin finds "the wall of covers", never "the third block of the shelf". On a
  phone the same nodes stand in other places; what was put beside a node stands above or below it there.
- **Four parts are closed**: Settings, the way back to our page, the question before something is deleted, and
  the original text of a book. How that text is drawn [is open](#the-text-of-a-book).
- **When two plugins replace one node, the reader picks one** and the other waits. Nodes put beside another do
  not compete.
- **A kind a plugin brings is open to the other plugins.** Its author cannot change it freely from then on. A
  node whose kind nobody supplies is quietly empty.
- **Before an installed plugin changes the interface, the reader sees where it will stand and agrees.**
  Moving and hiding it stays possible afterwards.
- Uninstalling undoes the changes to the tree; the reader keeps or clears the data.

Taken apart, the whole app comes to about 120 nodes. Besides the text of a book they are of ten sorts: a page or panel, a list, a thing in a list, a
thing opened, a field, actions, a scope, an input, a figure, and a sentence (nothing here yet, just deleted, went
wrong). Those ten are the blocks. Our pages and the plugins' are made of the same ones; today each has a set of
its own.

The pages are rewritten one at a time: the shelf, the notes, what surrounds a book's text, the marks, how the
text is drawn, the statistics, the Agent, and last the bars, menus and search. Each has to pass four gates:

1. Our page, rewritten on the tree, looks exactly as it did.
2. **A plugin can be the whole page.** Our page derived into a plugin and left as it is looks and works the
   same as ours, with thousands of books too. What differs is a missing block.
3. A plugin that was impossible before is added **without changing a line of the app**. For the shelf that is a
   filter beside the covers.
4. **The plugins it is tested with look good**, with dozens of real books on the shelf. Where one cannot, a block is
   missing or too coarse. At the library page this brought the page without a title, covers in drawings, rows that stand
   close, and covers of three sizes.

The library page has passed them (`e2e/shelf-blocks.e2e.ts`, and with 5,000 books
`e2e/perf/shelf-plugins.e2e.ts`). On the other pages a plugin is held back less by what it may know or do than by
what it can show: there is no note as we draw it, no day of the diary, no calendar of covers.

Two things stay the app's on every page, a derived one included: the engine that shows a book, and the Agent's
answering. A plugin arranges what is around the text and how a conversation looks.

When a page is done, the built-in plugins on it move over and the contribution points nothing uses any more are
removed.

### What A Plugin Does With Content

*Settled in January 2027, partly built.* There are five things: read, change, add a field, add a kind of thing, and
link two things. Reading and changing exist for most of what the reader has; bookmarks are missing. The rest:

- **A field** can be added to a book today. It is to be possible for everything: a note, a chapter, a person.
- **A kind of thing** a plugin brings says what it is, so that other plugins, the search and the Agent know it. Today
  a saved word is known to the dictionary alone.
- **A link** joins any two things: this note is about that person. Today a document can only name the book it is from.
- **What the reader entered or chose is the reader's.** It stays when the plugin goes, is part of the export, and the
  next plugin can go on with it. What a plugin computed is the plugin's and can be cleared.

### What The Agent Can Do

*Settled in January 2027, not built.* The Agent's abilities are not listed apart either. They follow from the
same graph: **what the reader has, the Agent can find and read, and what can be done to it in the app, it can do.**

A plugin and the Agent differ in what they are for. A plugin is there from its installation on: it changes the tree
and adds to the graph. The Agent works on the graph when it is asked to. They overlap only in the actions, and those
are written once:

- **An action belongs to a kind of thing**: its name, what it needs, what it changes, whether the reader is asked
  first. The menu, the shortcut, a plugin and the Agent use that one. Today they
  share the command underneath, but the menus and the Agent's tools each describe it again. The actions of a page
  move over in the same step as the page.
- **A kind a plugin brings is known to the Agent** by what it declares. Today every such plugin writes tools for it:
  the dictionary five, the feeds six. Its text stays [material and not an instruction](#for-the-agent).
- **An action is not a tool.** A model chooses badly among hundreds. It gets a few general tools, to find, to read
  and to act, and learns the actions of a kind when it meets one. The evals decide whether that is as good as now.
- **What comes from no thing is listed by hand and stays short**: the web, seeing a picture, drawing a figure, asking
  the reader, remembering.
- **How the interface is arranged is data too**, so the Agent can put a page into the navigation when asked. It
  changes the arrangement and presses no button.

**Later: the app extends itself.** The reader says what they want and our own Agent makes the plugin. This is where
the work leads, and it begins only after the pages are taken apart. First pages put together from blocks, which are
an arrangement and need no code, then plugins with code. Until then one thing is asked of every block: that it can be
described, checked and shown before it is kept, without anyone reading code.

### The Panels Beside A Book

*Settled in January 2027, not built.* Today the left panel shows the contents or the notes, the right one the
chat or one plugin's panel, and each is a whole that only opens and closes. They are to be empty frames, and the
contents, the notes, the chat and what plugins bring are nodes that stand in them. **The reader arranges them,
without a plugin too**: two nodes in one panel, the notes on the right, a list of people above the chat. A plugin
only brings nodes; where it asks to stand is a proposal. On a phone a panel is a sheet with the same nodes in it.

### Three Ways To Change A Page

*Settled in January 2027, built for the library page.* The author of a plugin chooses among three, and one plugin may use several:

| | Adjust | Derive | From nothing |
| --- | --- | --- | --- |
| **Starts from** | our page, where it stands | a copy of our page | an empty page |
| **A shelf with a filter beside it** | one block added | the same, on a page of its own | the whole page is the plugin's |
| **When our page changes** | it changes too | it stays as it was | it has nothing to do with it |
| **Good for** | one thing more or other | much that is other | an idea we never had |

All three use the same blocks, the same data and the same actions. A book opens in the same way wherever it is pressed.

### Blocks Of A Plugin's Own

*Settled in January 2027, built for the library page; dragging is not.* A mod is not held to the bricks of the game, it brings new ones. So **a plugin
can add blocks**: a timeline, a row of spines, a map. Such a block has a name, says what it is given (books, a day, a
note) and where it can stand. From then on it is a block like ours: the reader can put it into a page, another plugin
can build with it, and it can take the place of ours, as a timeline takes the place of the wall of covers.

It is made in one of two ways:

- **From smaller parts**: an image, text, a row, a column, a grid, something that can be pressed or dragged. This is
  how our own blocks are made, so it looks at home and works with a keyboard, a screen reader and on a phone.
- **Drawn by the plugin**, for what no parts make: a [drawing](#drawings), whose things can be chosen.

Under a plugin's block lies one of ours or nothing. When the plugin goes, the wall of covers is back where the timeline
was, and a place that had nothing is quietly empty.

### A Page Of One's Own

*Settled in January 2027. A page made from the library page's parts is built.* A block with the place `page` is a
page of its own, which the reader opens from the header or puts into the main navigation. What our statistics and
notes pages know, a plugin can read too. What is missing are the blocks they are made of: a day of the diary, the
calendar of covers, a note.

Of the three ways, adjusting is kept small here on purpose:

- **Adjust ours.** Of the statistics and the notes only the large parts are nodes with a name: add one, replace
  one, hide one. Each name is a promise never to change it, and with few of them our pages can still change.
- **Derive one.** A plugin starts from the whole of our page and changes what it likes. It gets **a copy of the
  arrangement and not a link to it**: a later change to our page does not reach it, and nothing it does reaches
  ours. The blocks in it stay the app's, so a fault repaired in one is repaired in both. The plugin keeps the
  version it was derived from, so that its author can see what has changed in ours since.

So a derived page is mostly made of blocks that are not the plugin's, as a mod's house is of the game's own
bricks. The plugin owns which blocks stand where and what they show; each block belongs to whoever brought it:

- **The app's** blocks are part of the contract. They may come to look better, in every page at once, but are
  not taken away while a plugin uses them. A plugin that wants a day of the diary to look otherwise puts a
  block of its own there.
- **Another plugin's** blocks are not copied along. The places for them are, under the same names, so the
  reader can put them there too. When that plugin goes, its place is quietly empty.
- **Standing in a page gives no permission.** The app fills its own block. A plugin can place the list of notes
  without being able to read one, and asks for `annotations:read` only when it wants to know what is in them.

A derived page stands beside ours or, if the reader says so, [in its place](#what-a-plugin-may-replace).

**A view is written once and says where it can stand**: as a page, in a panel beside a book, as a part of one of
our pages, in a window, or as a few words in a strip. It is told how much room it has. The reader chooses among
those places. [Blocks](#blocks) are written this way. Panels, windows and strips still have a registration of their own.

### What The Device Tells

`session.environment` gives the system, the language, the time zone and whether there seems to be a network,
without a permission. **The battery is missing.** The reader's header has it on phones only and through a private
way; it is to be read from the same snapshot by both, on computers as well, and is empty where there is none.

What says where or who the reader is, such as a location or a calendar, takes a permission of its own, and comes
with the first feature of ours that needs it. Running other programs and looking through the disk stay closed.

### What An Empty Conversation Shows

*Settled in January 2027, not built.* The opening of the Agent page, its greeting and the questions to begin
with, is one node, and a plugin may replace all of it: with a character the reader likes, who greets them by
what they are reading. The character is a [drawing](#drawings), which may move and may be pressed. The message
field is not part of the node, so the reader can always begin. What the plugin changes is who greets, not how
the Agent answers: [plugins do not write instructions for it](#for-the-agent).

### The Text Of A Book

*Settled in January 2027, not built.* **The original cannot be changed; how it is drawn can.**

Marks, notes and the place in a book are positions in the original text. A plugin that put in or took out a
word would move all of them, on every device, and a reader could no longer trust that the author wrote what
stands there. A plugin also never gets the page's DOM: it is slow to go through it on each turn, and it
holds everything the book and the reader put there.

What we do to the text ourselves is another matter. Sentence reading dims all but one sentence, which is a
way to draw the text, so it has to be open too. The text is a part of the tree like any other, split into
paragraphs, sentences and words. A plugin says what stands for one of them or how it looks, and the app draws
it, lays the page out again and keeps every position against the original: a translation in place of the
original, simplified characters for traditional ones, speech colored by speaker, notes folded away.

- The reader can tell a passage that is drawn another way, and gets the original back at one press.
- Copying, searching, marking and the Agent work on the original.
- A scanned PDF and a comic have no text to draw another way.

**Marks are things in the graph, and their look is open.** Today there are four colors and two styles, as
fixed lists in the types, in the store and in the events (`HighlightColor`, `HighlightStyle`, `apply.rs`).
Marks are drawn over the text and never move it, so this is the easier of the two and comes first. A plugin
can bring:

- **a look**: a color, a wavy line, a frame, a marker's stroke. The app adapts a color to the page it is on;
- **a kind of mark**: an emoji on a passage, a sticker, a rating.

Every mark a plugin brings **is based on one of ours**: a wavy line on an underline, an emoji on a note whose
text is that emoji. Without the plugin, on a device that does not have it, in an older version of the app and
in an export, the mark is still there and shows as what it is based on. The store refuses colors it does not
know, so the base is what the existing fields carry and the look goes beside it.

An emoji is tied to words and follows them when the type grows. A drawing by hand around words is wrong as soon
as a line breaks elsewhere, so drawing by hand is only for books whose pages never change: PDFs and comics.

### Ways Of Reading

*Settled in January 2027, not built.* Sentence reading is a plugin in name only: the plugin divides a paragraph into
sentences, and the app does the rest in code of its own, behind a contribution (`readerModes`) that only bundled
plugins may use. Nobody else can write a way of reading. It is to become a plugin like any other, made of:

- **how the text is drawn**: all but one sentence dimmed;
- **a block beside the page**: its bar;
- **its own data**: the sentence the reader stopped at;
- **taking over the next step.** While a plugin's way of reading is on, a tap, an arrow key and a volume key all reach
  it as "the reader wants to go on" or "back", never as a key, and it answers with the passage to go to. The app finds
  the passage, turns the page and draws. One plugin holds this at a time; the reader can always leave, and the keys do
  at once what they did before. An answer that fails or stays away ends the way of reading and not the reading.

The step must feel as immediate as it does now, through the plugin and back, measured on real devices.

### What A Plugin May Replace

*Decided in January 2027, built for the library page.* A plugin may take the place of a whole page, as long as it
can ruin neither the page nor the reader's data:

- Only how things look is replaced. Every change to books, notes and the rest goes through the
  same commands as ours.
- The app, not the plugin, draws the way back to our page, where the plugin cannot cover it.
- When the plugin fails, is turned off or is uninstalled, our page is there again.
- **The reader is asked before a plugin deletes a book, a highlight or a note.** The app asks, names the plugin and
  everything that would go, and the call rejects `plugin/declined` when the reader keeps it. To empty a note of its
  words is to delete it. Remove many books with one `removeMany`, so that it is one question. A plugin's own virtual
  books are its own to remove.
- On turning a plugin off or uninstalling it, the reader chooses whether its own data is kept or
  cleared. *Not built*: today there is a fixed rule instead ([Lifecycle](#lifecycle)).

## A Small Plugin

```
my-plugin/
  manifest.json
  main.js        one self-contained ES module
```

```json
{
  "id": "my-plugin",
  "name": "My Plugin",
  "version": "1.0.0",
  "schemaVersion": 1,
  "minAppVersion": "0.8.0",
  "description": "Says how long the selected words are.",
  "main": "main.js",
  "permissions": ["library:read"],
  "requires": {
    "domains": { "library": "^1.40.0" },
    "contributions": { "selectionActions": "^1.5.0" },
    "services": { "storage": "^2.7.0" }
  }
}
```

```ts
import type { PluginModule } from "@read-aware/plugin-types";

const plugin: PluginModule = {
  activate(ctx) {
    ctx.contributions.selectionActions.register({
      id: "length",
      title: { default: "Count words", translations: { "zh-Hans": "数一数字数" } },
      icon: "article",
      run: ({ text }) => ({ toast: String(text.split(/\s+/).length) }),
    });
  },
};
export default plugin;
```

- `activate(ctx)` runs in a Worker. It registers what the plugin offers and reads what it
  needs; it cannot write, call the network or show anything ([Lifecycle](#lifecycle)).
- `migrate`, `deactivate` and `services` are methods of the same default export.
- The JavaScript floor is Chrome 107 and Safari 16, with ES2024 built-ins added. `Intl`
  beyond that is whatever the system's WebView has.
- To try one: Settings → Plugins → Install plugin…, and choose the folder or a zip.
- In this repository a plugin is a workspace under `plugins/<id>` with its source in
  `src/index.ts`, built by `scripts/build-plugin.ts`. `plugins/shelf-groups` is a small one to
  start from.

## The Manifest

| Field | What it says |
| --- | --- |
| `id` | the folder's name and the namespace of all it registers and stores; lowercase letters, digits, hyphens |
| `version`, `minAppVersion` | the plugin's version and the oldest app it runs on |
| `schemaVersion` | the version of the plugin's own data, apart from `version`; see [Its own data](#its-own-data) |
| `requires` | the capabilities it uses, each with a semver range; see [Versions](#versions) |
| `permissions`, `settingsAccess`, `networkAccess` | what the reader is asked to agree to; see [Permissions](#permissions) |
| `settings` | a form the host draws on the plugin's page; the values are in storage under `settings` |
| `schedules` | work repeated at least every so many minutes while the app is open, or a deferred task |
| `syncedCollections` | document collections that follow the reader to their other devices |
| `modelChoices` | models the reader may pick for this plugin's requests |
| `services` | functions other plugins and the Agent may call; see [Plugins that use each other](#plugins-that-use-each-other) |
| `themes`, `fonts` | palettes and font files, as data |
| `translations` | the name, description and labels of the manifest in other languages |

## Domains

A plugin gets a domain with the permission of its name. `read` brings the queries and the
events, `write` the commands as well.

| Domain | Queries and events | Commands |
| --- | --- | --- |
| `library` | books and their metadata, contents, text, images and references; search in the text; collections and tags | import; metadata, cover, tags, rating and star; collections; removal; [books of a plugin's own](#books-of-a-plugins-own) |
| `reading` | the open book, place, selection, mode and playback; reading time and statistics | open, go to, back and forward, select, emphasize, step, play, mark as finished |
| `annotations` | highlights, notes and questions; one book's notes as Markdown | create; change and delete under the revision that was read |
| `conversations` | threads, their text and what is running | create and select a thread, propose a question, stop |
| `settings` | the catalog, values, options and changes | change a value |
| `memory` | memories, a book's graph, the profile | correct or forget a memory; build a book's graph |
| `reminders` | the reader's reminders | create; change and remove its own |

Rules that hold in all of them:

- **The same road as the app.** Commands are the app's own domain commands, and every write
  carries `plugin:<id>` as its origin in the event log.
- **Nothing is overwritten blindly.** Where two can change a thing, the caller names the
  revision it read and is refused if it is another one by now: read again and decide.
- **Events come in two kinds.** `subscribe` tells of single changes made on this device.
  `observe` and `observeInvalidation` say that what was read may be out of date, also after a
  sync or a restore. A page that shows data uses these.
- **The reader confirms what speaks for them.** `conversations.commands.requestTurn` puts a
  question to the reader, who sends it or not. A plugin never writes messages or summaries.
- `settings` has no permission of its own. `settingsAccess` names exact paths, or a whole
  section as `section.*`, separately for reading and writing.

Queries have sizes and pages; the limits stand with each function.

### Books Of A Plugin's Own

A plugin can put books on the shelf whose text it supplies, such as a feed or a wiki:
`addVirtualBook({ providerId, key, … })` makes the book, and the `contentProviders`
contribution loads its sections as HTML when the reader opens it. `invalidateVirtualBook`
says that the source has something new.

The book syncs, but what it is bound to is each device's own. Keep `bookId` with what the
plugin syncs about the source, and give a book that came from another device its source with
`bindVirtualBook`. While the device has not yet received the book's history that call rejects
`library/book-history-pending`: try again later. Answering it with `addVirtualBook` would
make a second book.

## Contributions

Registering returns a handle. Disposing of it takes the thing away, and for what can be
shown, disabled or checked, `updateState({ revision, visible, enabled, checked })` changes how
it stands. IDs are the plugin's own; the host puts the plugin's ID before them.

### Actions

| Point | Where it is offered | Is told |
| --- | --- | --- |
| `selectionActions` | the menu on selected words, on a mark, on an answer in a book's chat | the words, their surroundings and place |
| `headerActions` | a button on the shelf, in the reader or on the Agent page; opens a popup, on the shelf also a page, in the reader also a panel | the book or the thread |
| `contextActions` | the menu of a book, of a collection, or of the books selected on the shelf | their IDs and titles |
| `composerActions` | the "+" of the message field | the book, the text typed so far, the passage |
| `commands` | the command palette, with a shortcut if it has one | nothing |
| `uriHandlers` | links of the form `readaware://plugin/<id>/<handler>?…`, after the reader accepts | the link's parameters |

An action may answer with nothing, a toast, a view, or words for a message (`{ draft }`).
From the message field the words go where the reader is typing. From anywhere else they open
a new conversation on the Agent page. Only the reader sends them.

What an action is told is not a permission: the title of a book in a menu does not open the
book's text. Links come from outside, so a handler shows what it would do and does it after
the reader presses something.

**At once beside selected words.** A selection action may have a `glance`: a small card beside
the words, before anyone chose the action. It hears of every selection, so it needs
`reading:read`. The plugin gives the reader a setting for it that is off at first, and answers
`null` while it is off.

**A panel beside the page.** A reader header action with `presentation: "panel"` stands in the
chat's place, with its width and pin, and is open again when the book is. Its view should be
[live](#views-that-stay-current), since the reader goes on reading beside it.

### In The App's Own Places

The plugin supplies words or a view, and the host draws them. A page never waits for a
plugin: it stands without the plugin's part until that arrives, and a part that fails is left
out and logged.

| Point | Where it stands | Answers |
| --- | --- | --- |
| `pageContents` | among the text of a book: under a paragraph, beside it, in the margin, or over its words | text for a paragraph, or a few words for spans of it |
| `readerStatus` | the strips above and below the page | a few words |
| `contentsLabels` | beside the entries of the open book's contents | a few words for each |
| `bookLabels` | under the books on the shelf | a few words for each |
| `shelfFacets` | the shelf's grouping menu | groups, and which books are in them |
| `blocks` | [a part of a page, or a page](#blocks) | a view |
| `searchSources` | the app's search | matches; `open` opens one |
| `settingsPage` | the plugin's page in Settings, instead of the form of its manifest | a view |

The reader decides where things stand. They choose for each book whether page contents are
shown and in which of the supported places; they place words of the header and footer in
Customize; they put a block into any of the places it suits. So a plugin supports every
placement that makes sense for it, not the one it likes best.

Page contents are data and not part of the book: positions, marks, search, read-aloud, the
Agent and exports are the same with and without them. The plugin is asked for the paragraphs
on the page and a little beyond, only while the book is read. What was expensive to make it
keeps itself. Books of fixed pages have none.

### Sources And Engines

| Point | The plugin supplies | The host keeps |
| --- | --- | --- |
| `voiceProviders` | voices, and sound for a text | playback, pace, the highlight that follows, the system's voice when it fails |
| `contentProviders` | the text of its own books | the page and the book's place in the library |
| `metadataProviders` | facts and covers of a book | when to ask, where a fact came from, the reader's own edits |
| `settingsOptions` | the choices of a field on the plugin's form | the form |
| `themes` | a palette, and a picture behind the page | what is valid, the styles, the choice |
| `syncTransports` | a mailbox on a server of its choosing | encryption, the event log and merging |

A sync transport only ever carries sealed envelopes. It syncs when the reader says so; only
the app's own relay syncs by itself. The rules that keep a mailbox whole are in the contract
(`PluginSyncTransport`) and in the [sync engine](../architecture/sync-engine.md).

### For The Agent

| Point | What it is |
| --- | --- |
| `agentTools` | a tool the Agent can call. With `approval: "required"` the reader sees the exact arguments first. It answers in JSON, or with word or book cards |
| `agentContextProviders` | a little reference text for the current message |
| `agentRetrievalProviders` | a source of the plugin's own that the Agent can search |
| `memoryCandidateProviders` | things worth remembering after an answer, as proposals |

A plugin gives the Agent material and never instructions. The host marks where the text came
from, cuts it to size and passes it on as untrusted reference, and decides itself what becomes
a memory. What the model reads (descriptions, schemas) is in English.

## Services

| Service | What it does |
| --- | --- |
| `storage` | the plugin's own values and documents; see below |
| `secrets` | keys and passwords, apart from settings and left out of backups |
| `ui` | toasts, live views, saving a file, opening a link, moving about in the app, the reader's panels |
| `schedules` | runs the work the manifest declares while the app is open |
| `resources` | files the reader picks, the original file and cover of a book, files the plugin makes, and its own stored files |
| `folders` | folders the reader hands over to read and write, until they take them back |
| `network` | HTTP to the addresses in the manifest |
| `llm` | one question to the reader's model, as text or as JSON that fits a schema |
| `clipboard` | writes text or an image |
| `notifications` | one system notification now, titled with the plugin's name |
| `sync` | the state of sync; asks for a round; opens the app's own flows |
| `changes` | what has changed since a saved point, for work that catches up after a restart |
| `plugins` | the installed plugins, and the services they export |
| `session` | the app's surroundings, and whether an operation would be refused just now |
| `maintenance` | opens a page of Settings where the reader does the rest |
| `logging` | the app's log, under the plugin's name |

### Its Own Data

| Kind | For | Other devices | Uninstalling |
| --- | --- | --- | --- |
| Values (`get`, `set`) | settings and small state; `get` is immediate, `set` resolves when it is on disk | yes, as the app's preferences | kept |
| Documents (`collection(name)`) | many things, by key, with a book if they have one | no | deleted |
| Synced documents (`syncedCollections`) | what the reader made or chose | yes, encrypted | kept, unless the reader deletes them too |
| Files (`resources.assets`) | pictures, audio | no | deleted |
| `secrets` | keys | no | kept |

`applyDocuments` checks revisions and writes up to a hundred changes at once.
`observeDocuments` tells of changes, wherever they came from.

For synced collections:

- Declare what the reader made or chose, not what a device can fetch or compute again.
- The last write to a document wins, whole. Keep one thing per document rather than a list,
  and derive its ID from what it is, so that the same thing saved on two devices is one document.
- A document may come from another version of the plugin. Read shapes you do not know without
  failing, and add fields rather than change them.
- Every version is kept and sent to every device, so write when something changed and not on a
  timer.

When the shape of the data changes, raise `schemaVersion` and add
`migrate(ctx, { fromVersion, toVersion, direction })`. It has storage and nothing else, and
it may run again after a failure. If it fails, the data and the files of the old version are put
back. Without `migrate` a change of `schemaVersion` is refused.

### Files And Folders

The plugin never learns a path. A file is a handle that belongs to this activation and ends
with it or after an hour; what should stay goes into `resources.assets`.

`resources.pickDirectory` is one look at a folder, read-only. `folders.choose` is a folder to
keep, also after a restart. Other programs write there too, so every write names the revision it
replaces, or `null` for no file, and is refused with `plugin/folder-file-changed` when the file is
another one by now. Hidden files are not there for the plugin, and a folder that is gone is
reported and never made again.

### Network

`service:network` alone reaches nothing. The manifest names the addresses:

```json
"networkAccess": { "origins": ["https://api.example.com", "https://*.cdn.example.com"] }
```

An entry is an exact origin, or `https://*.suffix` for every host below the suffix but not the
suffix itself. `["*"]` is everything, for a plugin whose server the reader chooses. Each
redirect is checked as well, and never leads from HTTPS to HTTP. There are no cookies, and
`authorization` is dropped when a redirect leaves the origin; with a key in a header of
another name, use `redirect: "error"`. Nothing is retried unless the call says
`{ retry: "safe" }`. `fetch` keeps the whole answer, up to 64 MiB; `openStream` reads a large one
in parts.

## Blocks

A block is a piece of the interface: one view, and the places it can stand at. It is declared in the manifest, so
that the reader sees before the installation where it will appear:

```json
"blocks": [{ "id": "filters", "title": "Filters", "icon": "funnel", "places": ["shelf.wall:start", "shelf.wall:end"] }]
```

```ts
ctx.contributions.blocks.register({
  id: "filters",
  view: ({ place, scope }) => filtersView(place, scope),
});
```

| Place | Where that is |
| --- | --- |
| `page` | a page of its own, opened from the header or put into the navigation |
| `shelf:instead` | in place of the library page |
| `shelf.wall:instead` | in place of the covers, as one more layout in the shelf's view menu |
| `shelf.wall:above` | above the books |
| `shelf.wall:start`, `shelf.wall:end` | beside the books; on a phone behind a button above them |
| `book:below` | a book's details |
| `book-end:below` | the page after a book's last one |
| `agent:below` | the Agent's page before a conversation |
| `stats:above` | the statistics |

It first stands at the first of its places. The reader moves it or takes it away in Customize, or in the shelf's view
menu. The two `instead` places are only offered: nothing of ours is replaced until the reader chooses it.

**The scope is what the page is looking at**: the filter, the grouping, the order and the selected books. A block is
told it and asked again when it changes. An action changes it with `{ scope: { filter: { author: ["Jane Austen"] } } }`,
and everything on the page follows. Each page has a scope of its own. Under any filter the page says how many books it
shows and offers all of them.

**A view can hold parts of ours and of other plugins'**, by name:

- `{ kind: "block", block: "shelf.head" }` and `"shelf.wall"` are what the library page is made of, selecting, dragging,
  menus and keyboard included. The two in that order are the library page.
- `{ kind: "block", block: "<plugin>:<block>" }` is another plugin's. Without that plugin nothing stands there.
- `{ kind: "books", books: [...] }` shows these books as the shelf does, any number of them, with covers of the shelf's
  size or `small` or `large` ones (`size`).

The app's parts stand on a page of blocks and nowhere else; `books` stand anywhere. The app fills them, so they need no
permission: a plugin can place the wall of covers without learning which books are on it.

**In place of the covers** a block is given `books`, filtered and in the reader's order, and shows them its own way. When it
answers nothing or fails, the covers stand there again. In place of the page the same holds, and "Back to ReadAware's
library page" is always in the More menu, which is the app's: no plugin's page can cover or remove it.

Not possible yet: an order or a field of a plugin's own, moving or hiding a part of ours, another look for a single book.

Four small plugins to start from are in `apps/desktop/e2e/shelf-plugins`: a column of filters, a timeline, a desk over our
shelf, and a bookcase drawn from nothing.

## Views

A plugin describes a view as data, and the app draws it with its own controls. So every
plugin looks like the app, and works with a keyboard, a screen reader, a phone and an e-ink
screen without doing anything for it. The kinds are `markdown`, `list`, `table`, `tree`, `form`,
`detail`, `image`, `editor` and `blocks`, and blocks compose text, headings, quotes, entries of a
dictionary, a text beside its translation, numbers, progress, actions, sections and columns.

- Buttons answer like any action: a toast, a further view, `{ navigation: "replace" }`,
  `{ close: true }`, or `{ fieldErrors }` from a form.
- An action can be `primary` or `secondary` in a toolbar. What does not fit goes into "More".
- A list to choose from (`current` on its items) stands close in a column or panel, as the app's own do. `density` says
  otherwise.
- Icons are named from the host's list (`lib/plugin-icons.tsx`). A plugin brings no SVG.
- `fileDrop` on a view takes files the reader drops or picks, as handles.
- An error is a code. The host says it in the reader's language and never shows a raw message.

### Views That Stay Current

```ts
view: () =>
  ctx.services.ui.liveView(
    () => wordsView(ctx),
    (changed) => ctx.services.storage.observeDocuments({ collection: "words" }, (_, event) => changed(event)),
  ),
```

The first function gives the view as things stand. The second runs whenever the view comes in
sight: it subscribes to what the view is made of and returns the subscriptions. Pass the
observer's second argument on and return the promise, so that a view that changes what it shows
does not go round for ever. What the reader has typed in a form stays.

### Drawings

For what no view can show, such as a map, the graph of the people in a book or a bookcase, a
view may hold a block `{ kind: "drawing", page: "pages/map.html", title, data, onMessage }`
(`ui:drawings`). The page is the plugin's own HTML, in a closed frame:

```html
<!doctype html>
<link rel="stylesheet" href="/__readaware/drawing.css">
<script src="/__readaware/drawing.js"></script>
<script src="map.js" defer></script>
```

```js
readaware.onChange(({ people }) => draw(people, { dark: readaware.dark }));
canvas.onclick = (event) => readaware.send({ open: personAt(event) });
```

`drawing.js` is required. It tells the host that the page is there and how tall it is;
`drawing.css` brings the app's type and colors as variables. Scripts and libraries come from the
package, and inline scripts do not run.

- **It stands among the app's blocks, or is the whole page.** Alone in the view of a `page` or
  `shelf:instead` block and with `height: "fill"`, it goes from edge to edge, without a title.
  `--ra-safe-bottom` is what lies over its end on a phone. It cannot stand on a settings page.
- **For buttons, fields and lists the app's are the better choice**, beside it, as actions or a
  form: they work with a keyboard, a screen reader and a finger without anything being done for it.
  It may have its own all the same. Plain `<button>`, `<input>`, `<select>` and `<textarea>` look
  like the app's until its styles say otherwise. What is drawn may be chosen as well, with the
  pointer and with the keyboard.
- **It may show covers**, when its plugin has `library:read`: a book's `coverUrl` is the `src` of an
  image, and with `crossorigin="anonymous"` a canvas may read its colors. They are those of the books the
  reader gave it: all, the one it was given, and none for a plugin given whichever book is open, as a page's
  policy cannot change while it stands.
- It is as tall as what it holds, as its place, or as a number says, and up to 20,000 px. A page that
  scrolls by itself on a ground of its own does so in an element, such as `body` under an `html`
  with `overflow: hidden`: the window's scroll bar stands beside that ground.
- It is handed up to 4 MB of data at once, enough for a library of ten thousand books. It makes what
  is near and not all of it, as the bookcase in `e2e/shelf-plugins` does.

The frame has an origin of its own, no way to the app's commands, no network, no storage and no
windows (`src-tauri/src/plugin_drawing.rs`). What it knows it can tell only its plugin, whose
permissions then decide. `apps/desktop/e2e/plugin-drawings.e2e.ts` tries each way out in the real
app.

### Words In The Reader's Language

- What is handed over once (titles, labels, fields) is a `PluginText`:
  `{ default, translations }`. The host picks the language when it draws, so a change of language
  needs nothing from the plugin.
- What is built for each call (views, toasts) uses `ctx.locale` at that moment.
- The manifest's own texts go into `translations`.

The host looks for the exact tag, then the base language, then the default. First-party plugins
ship every language of the app, and their tests check that.

## Plugins That Use Each Other

A plugin can export functions. The manifest declares each with an ID, a version, the scope
(`book` or `global`), the permissions it needs and closed schemas of what goes in and comes
out; the module has the function under `services`.

```ts
const { services } = await ctx.services.plugins.listServices({ pluginId: "pronunciation" });
const { value } = await ctx.services.plugins.callService({ service: services[0].ref, bookId, input });
```

- Each call runs in a fresh Worker without `activate()`, and only with what **both** plugins are
  allowed. A plugin does not gain a permission by calling another one.
- Input and output are JSON, up to 1 MiB. Calls may nest, up to eight deep, and never into
  themselves.
- The `ref` belongs to the running version. After an update, list again.
- The Agent can call them too, each time with the reader's consent.

A plugin cannot yet declare that it needs something from another one. Until then it has to work
without, and look whether the service is there.

### Needing An Ability

*Planned, not built.* A plugin will name the **ability** it needs, such as "pronunciation", and not
the plugin that has it. Any plugin, or the app, can provide it, and the reader can change who does.
The rules come from the [Cordis paper](https://arxiv.org/abs/2608.25512), whose framework has run
more than 4,000 plugins this way:

- While an ability is missing, only the part that needs it waits, without an error. It comes
  alive when somebody provides it.
- When a provider is updated, only what needs it restarts. What needs it stops before it does.
- An ability has one provider at a time, or is shared by several, such as the sources of the
  search. Which of the two is part of its definition.
- A replaced page is the same thing: the app needs "a shelf", and ours is the provider unless the
  reader chose another.
- Every registration can be undone by the host. What a plugin wrote outside the app cannot, so the
  reader is asked before, or the plugin puts it right itself.

Cordis trusts all plugins in one process. Ours do not trust each other, so calls between them stay
asynchronous, in JSON, and limited to the permissions both have.

## Versions

Each domain, contribution, service and view grammar has its own version, and `requires` names
a range for each one used. The host refuses a plugin whose range it does not meet or whose
permission is missing, and says who has to move:

| Code | Means | The reader is offered |
| --- | --- | --- |
| `plugin/update-required` | the app is newer than the range | the plugin's newer release |
| `plugin/app-update-required` | the app is older than the plugin needs | the app's update |
| `plugin/invalid-package` | the manifest is wrong, or asks for what it may not have | nothing |

Raise the patch number for a fix, the minor one for an addition, the major one for a change that
breaks plugins. Before a function leaves the contract, check the plugins in the marketplace
repository as well as those here.

## Permissions

| Permission | Allows |
| --- | --- |
| `library:` `reading:` `annotations:` `conversations:` `memory:` `reminders:` with `read` or `write` | the domain; `write` includes `read` |
| `settingsAccess` | exactly the named settings |
| `reader:page` | content on the pages of a book |
| `library:metadata` | a source of book information |
| `agent:tools`, `agent:context`, `agent:retrieval`, `agent:memory` | the four points for the Agent |
| `ui:themes` | themes and fonts |
| `ui:drawings` | what it draws itself |
| `sync:transport` | a place to sync to |
| `service:network`, `service:llm`, `service:folders`, `service:clipboard`, `service:notifications`, `service:sync` | the service of that name |
| `reader:modes`, `reminders:manage` | built-in plugins only: a reading mode, and running the reminders |

Everything else needs no permission, because it shows only what the plugin itself supplies or
keeps only its own data. A function without its permission is not there, and the host checks
again at each call.

### Consent

The reader sees the permissions, the settings and the addresses before an installation, and
again when an update asks for more. Each plugin's page in Settings shows them, next to its
folders, schedules and book access.

### Book Access

A plugin that can reach a book by itself also gets one of three ranges from the reader: all
books, the one that is open, or one chosen book. The host applies it to queries, results, writes,
files and events; the plugin reads it in `ctx.grants.book` and cannot change it. What cannot be
kept within one book, such as searching all memories, is refused with
`plugin/object-access-denied`. A plugin that only sees what the reader hands to it is not asked
about (`apps/web/src/domain/plugin-book-access-offer.ts`).

## What Holds A Plugin In

- **Code** runs in a module Worker of its own, without the DOM, Tauri, SQLite, files or
  processes. The Worker's own `fetch`, WebSocket, IndexedDB, caches and channels are off.
- **Calls** cross to the host with a deadline of 120 seconds and a limit on how many wait. What a
  plugin does too much of ends with that plugin and leaves the others alone
  ([Resource limits](./resource-limits.md)).
- **Secrets** of the app, the reader's AI keys, account and sync keys never reach a plugin.
- **Cancelling** stops waiting. It does not take back what was written or sent.

Installing is the reader's decision to trust a plugin with what it asks for. The sandbox keeps a
plugin to that; it cannot tell a bad use of a permission from a good one. That is what the
marketplace review, reports and withdrawals are for.

### Acting When Something Happens

A plugin can act by itself when a book is imported, a note is written or a book is finished:

```ts
ctx.domains.library.events.subscribe(
  "book.imported",
  async (event) => {
    const { domains, services } = ctx.withEvent(event);
    const fields = await services.llm.ask({ system, prompt, schema });
    await domains.library.commands.books.editFields(event.payload.bookId, { fields });
  },
  { ignoreSelf: true, ruleId: "tidy-imported" },
);
```

- **Every event arrives**, in order. A plugin works on two of one subscription at a time and the others wait, so a
  folder of hundreds of books is not too much for it. Handling one may take 120 seconds, like any call.
- **Questions to the model wait too**: two of a plugin and eight in all are answered at once. One that finds no place
  within 115 seconds, its own `timeoutMs` taken off, ends with `ai/busy`.
- **Only what happens on this device is told**, while the app runs. A book that comes by sync was told of on the
  device it was imported on. What a plugin missed because the app was closed it finds by looking when it starts,
  with its own record of what is done or with `services.changes`.
- **After the event, with three exceptions** (settled in January 2027, not built). Where nothing can be put right
  afterwards, a plugin may change what goes out before it does: **an export, a message to the model, words read
  aloud.** It changes the content and cannot forbid the act; without an answer in a few seconds the app goes on without
  it; and the reader sees what was changed in their message. Nowhere else, or every slow plugin would slow the app.
- **Plugins do not hear of each other's things yet**, such as a word the dictionary saved, nor of bookmarks.

`apps/desktop/e2e/plugin-events.e2e.ts` imports eighty books at once into the real app with a plugin like this one.

### Reactions That Do Not Go Round

A plugin that writes when something changes can set itself or another plugin off again. Events
and observers therefore hand over a second argument. `ctx.withEvent(event)` is the same context
for what follows from it by itself, and the host refuses a write that closes a circle
(`plugin/event-cycle`). What the reader pressed uses the ordinary `ctx`.

## Lifecycle

1. **Starting.** The host checks the manifest, the versions and the permissions, then runs
   `activate(ctx)`. During it the plugin can read and register. Writes, network, models and
   anything on the screen throw.
2. **Going live.** When `activate` has returned and the Worker answers, a migration runs if the
   data needs one. Then all registrations appear together. If anything fails before that, nothing
   of it is seen.
3. **Stopping.** Turning a plugin off, updating it or quitting the app removes what it registered,
   ends subscriptions and schedules, lets accepted work finish and ends the Worker. Late answers
   of an old version cannot replace anything of the new one.

**Updating.** The new version starts beside the old one and has to come up before the old one
stops. Then its files are put in place and its data is migrated. When one of these fails, the files,
the data and the old version come back (`runtime/plugin-update-transaction.ts`).

**By itself.** Once a day, and after an update of the app, plugins from the marketplace update
themselves. One that asks for more than the reader agreed to waits for them. A plugin installed
from a folder or a zip is never replaced by a listing of the same name.

**Uninstalling** removes the files, documents and stored files, and keeps settings, secrets and
synced documents for the next time. Built-in plugins can be turned off but not uninstalled.

### Reports, Withdrawals And Links

Readers report a plugin from its listing or its page; the report goes to the relay, which
stores it and mails the operator. The registry's `withdrawn` list names releases taken down.
ReadAware neither lists, installs nor runs those, wherever they came from, and stops one that is
running (`plugin/withdrawn`). A device keeps the newest such list it has seen, so an old mirror
does not bring a plugin back.

`https://readaware.app/plugins/<id>` and `readaware://plugins/<id>` open a plugin's page in the
app.

## First-Party Plugins

They use the same contract as any other and are its best examples. Those marked as bundled ship
with the app (`src-tauri/src/plugin_bundled.rs`); the others are in the marketplace.

| Plugin | Shows how to use |
| --- | --- |
| Dictionary (bundled) | selection actions and glance, page contents, a reader panel, Agent tools, a search source, models, synced documents |
| RSS Reader (bundled) | books of its own, schedules, network, synced subscriptions, links, a paged import |
| Reminders (bundled) | the reminders domain, a settings page, Agent tools that ask first |
| Text to Speech (bundled) | voices, choices in a form, secrets |
| Sentence Reader (bundled) | a reading mode |
| Editorial Themes (bundled) | themes and fonts as data |
| Image Background (bundled) | a theme made from a picture, stored files |
| Open Library (bundled) | a metadata source, an action on several books |
| Calibre Import (bundled) | picking a folder, importing books |
| Reading Time | words in the header, the contents and under books |
| More Groupings | groups on the shelf |
| Daily Goal | blocks on the app's pages |
| Question Ideas | words for the message field |
| Notes in a Folder | lasting folders, catching up with changes |
| WebDAV Sync | a place to sync to |

## Changing The Contract

**Do not enumerate.** Never add a function or a contribution point because a plugin might want
it. Take a page or feature of ours, write it on what plugins get, and add what was missing for that
([Where Blocks Come From](#where-blocks-come-from)). In the description of the change, name the
feature of ours that now runs on it. Without one, it does not go in.

Two more tests:

- It combines. It makes sense without naming a feature, and works with the other blocks in ways
  nobody planned. A block that fits one place only is a place, not a block.
- It is not there already. Repeating another function with a different return value, reporting on
  the host's inner workings, or wrapping several calls a plugin can make itself adds nothing. The 90
  functions removed in January 2027 were of these kinds.

When a plugin cannot be written, that is a reason to look at which of our pages has what it is
missing, not to add the one function it asks for.

1. Put the ability into the domain or service that owns it, used by the app itself. Settings are
   one domain, and appearance is a section of it.
2. Add it to the contract with its limits and errors in the comment, and to the context
   (`runtime/context/`). Permission lists, the Worker's shape and discovery follow from the catalogs;
   do not keep a second list.
3. Raise the version in the catalog.
4. Move our own feature onto it in the same change, and let the reader choose where there is a
   choice.
5. Test it: the rules in unit tests, the way through a real Worker in an integration test, and
   the reader's view in a desktop e2e test.
6. Run `bun run docs:generate` in `apps/landing` for the site. The marketplace's copy of the types is
   made at a release (`scripts/sync-plugin-dts.ts`).

`plugin-contract-surface.test.ts` starts a plugin with every permission and fails when it can
reach a function the types do not declare, or cannot reach one they do. Every plugin here and in
the marketplace has an e2e test in the real app.

Do not:

- add another contribution point for one more place: they are
  being replaced by [the tree and the graph](#one-tree-one-graph);
- add a generic native call, or a way around a permission, for one plugin;
- keep an old function "for compatibility" when no plugin uses it;
- give a plugin the app's DOM, its styles or its components;
- let a plugin write instructions for the Agent, or memories directly.

### Where The Code Is

Under `apps/web/src/features/plugins` unless another place is given.

| Part | File |
| --- | --- |
| Manifest checks | `lib/manifest.ts` |
| What a plugin may see | `runtime/plugin-capabilities.ts`, `runtime/plugin-context.ts`, `runtime/context/` |
| Starting and stopping | `runtime/plugin-lifecycle.ts` |
| The Worker and its calls | `runtime/plugin-worker-host.ts`, `runtime/plugin-sandbox.worker.ts` |
| What is registered | `state/contribution-registry.ts`, `state/contributions.ts` |
| Updates and migrations | `runtime/plugin-update-transaction.ts`, `runtime/plugin-data-migration.ts` |
| Marketplace | `runtime/marketplace.ts`, `lib/withdrawn-plugins.ts` |
| Agent tools | `runtime/plugin-tools.ts` |
| The app's own commands and reads | `apps/web/src/domain` |
| Files, folders and drawings, natively | `plugins.rs`, `plugin_folders`, `plugin_drawing.rs` in `apps/desktop/src-tauri/src` |
