# Alepha @alepha/ui

Shared Base UI and Tailwind components for Alepha apps. Edited directly; bugfixes propagate via normal dep updates.

## Installation

Part of the Alepha framework, published on its own:

```bash
npm install @alepha/ui
```

## Overview

`@alepha/ui` is the shared component library for Alepha applications, built
on Base UI and Tailwind, with [lucide](https://lucide.dev) icons.

Unlike the rest of the framework, these components are **meant to be edited
directly**: `src/` ships alongside the built `dist/`, so you can copy a
component into your app and change it, or depend on the package and let
bugfixes arrive through normal dependency updates.

## Import paths

The package is twenty-four modules, one subpath each. The primitives are the package
root; everything heavier is a subpath of its own, so an app loads only what it
renders:

```ts
import { Button, cn, useToast } from "@alepha/ui";
import { AdminRouter } from "@alepha/ui/admin";
import { AutoForm } from "@alepha/ui/form";
import { DataTable } from "@alepha/ui/table";
```

Load the stylesheet once, at your app's entry point:

```ts
import "@alepha/ui/styles.css";
```

An MCP Apps view loads `@alepha/ui/view.css` instead, and only there: the same
theme, without the fonts, with only the classes the view uses.

A module's files are private: import from the subpath, never from a file
inside it. Inside the package the rule is the opposite - every import is
relative and names a concrete file - and `check:conventions` enforces both
the module map and that `@alepha/ui` (the root) imports no other module.

## What's inside

| Subpath                      | What it holds                                                                                                                                                                                                                    |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@alepha/ui`                 | The primitives (`Button`, `Input`, `Card`, `Badge`, `Dialog`, `ChoiceDialog`, `Sheet`, `Tooltip`, `Sidebar`, and the rest), `cn`, `useToast` + `Toaster`, `useDialog` + `DialogProvider`, `useIsMobile`, `TimeAgo`, `UserAvatar` |
| `@alepha/ui/form`            | `AutoForm`, `Control` and the per-type renderers (`ControlSelect`, `ControlDate`, `ControlUpload`, ...), `FormField`, `resizeImage`                                                                                              |
| `@alepha/ui/settings`        | The settings kit: `$settingsDialog`, `$settingsSection`, `useSettingsDialog`, `SettingsSection`, `SettingsRow`, `SettingsDangerSection`                                                                                          |
| `@alepha/ui/table`           | `DataTable` and its parts, `paginateLocal`, `useTableSelection`, `PermissionMatrix`                                                                                                                                              |
| `@alepha/ui/tree`            | `TreeView`, `useTreeState`, and the tree model (`buildTree`, `flattenTree`, `resolveDrop`, ...); the pane handle is `PaneResizer`, in the core entry                                                                             |
| `@alepha/ui/markdown`        | `MarkdownView` and the diagram parsers. See the section below                                                                                                                                                                    |
| `@alepha/ui/markdown-editor` | `MarkdownEditor`, `MarkdownModeToggle`, formatting toolbars, and markdown transforms on CodeMirror 6 (optional peer dependencies, client-only lazy chunk). Opt-in                                                                |
| `@alepha/ui/lightbox`        | `AttachmentLightbox`, `AttachmentHtmlPreview`, and `attachmentPreview` for previewing images, video, PDF, HTML, code, and text attachments                                                                                       |
| `@alepha/ui/shell`           | `AppShell`, `NavShell` and its `Spotlight`, `PlateLayout`, `DetailLayout`, `ConfigLayout`, `AppActions`, the header buttons, `ActionErrorToaster`                                                                                |
| `@alepha/ui/auth`            | `AuthRouter` and its pages, `TurnstileWidget`                                                                                                                                                                                    |
| `@alepha/ui/account`         | `AccountDialog`, `accountDialogOptionsAtom`, and the account sections                                                                                                                                                            |
| `@alepha/ui/admin`           | `AdminRouter`, `$pageAdmin`, the admin pages and `AdminAnalytics`                                                                                                                                                                |
| `@alepha/ui/organizations`   | The organization screens: `MyOrganizations`, `MyOrganizationInvitations`, `OrganizationMembers`, `OrganizationRanks`, `OrganizationInviteDialog`, `OrganizationTransferOwnershipDialog`, and their parts                         |
| `@alepha/ui/ai`              | The in-app assistant over `alepha/api/ai`: `AiChat` in a drawer, docked or floating, the headless `useAiChat`, and `useAiContext` for a page to declare what it shows                                                            |
| `@alepha/ui/swagger`         | `$uiSwagger`, the API explorer page over the app's OpenAPI document, and its parts. See the section below                                                                                                                        |
| `@alepha/ui/chart`           | The recharts wrapper (`ChartContainer` and its parts). Opt-in                                                                                                                                                                    |
| `@alepha/ui/command`         | The command palette on Base UI's `Autocomplete` (`Command`, `CommandDialog`), ranked by cmdk's scorer. Opt-in                                                                                                                    |
| `@alepha/ui/calendar`        | The react-day-picker wrapper (`Calendar`). Opt-in                                                                                                                                                                                |
| `@alepha/ui/otp`             | The input-otp wrapper (`InputOTP`). Opt-in                                                                                                                                                                                       |
| `@alepha/ui/resizable`       | The react-resizable-panels wrapper. Opt-in                                                                                                                                                                                       |
| `@alepha/ui/sortable`        | `useSortableList` and `useSortableItem`: a vertical list reordered by dragging or from the keyboard, on `@dnd-kit`. Opt-in                                                                                                       |
| `@alepha/ui/view`            | The primitives an MCP Apps view can use, without the router or the server (`Button`, `Card`, `Badge`, `Table`, ...). Goes with `@alepha/ui/view.css`                                                                             |
| `@alepha/ui/i18n/en`         | `uiEn`, the English catalogue, for an app whose fallback language is not English                                                                                                                                                 |
| `@alepha/ui/i18n/fr`         | `uiFr`, the French catalogue for every key the package asks for                                                                                                                                                                  |

The six opt-in wrappers import only the root, so a heavy dependency (recharts,
react-day-picker, input-otp, react-resizable-panels, `@dnd-kit`) is loaded by the app
that imports its subpath and by nothing else.

> `useDialog()` throws without a `<DialogProvider>` above it, and toasts need a
> `<Toaster />`. `AppShell` mounts both unless it is `embedded`, and so do
> `NavShell` and the admin layout, which render it. `AccountDialog` registers no
> route: it is drawn by the `<DialogProvider>` of the shell around it.
> `AuthRouter`'s pages, a standalone mount and an `embedded` `AppShell` mount
> neither, so the layout around them has to (only one `<Toaster />`, or every
> toast shows twice).

## Example

`AutoForm` pairs with `useForm` from `alepha/react/form`. The schema is the
single source of truth - field types, validation, and layout hints all come
from it:

```tsx
import { AutoForm } from "@alepha/ui/form";
import { z } from "alepha";
import { useForm } from "alepha/react/form";

const profileSchema = z.object({
  username: z
    .string()
    .min(2)
    .max(32)
    .meta({ $control: { icon: "user" } }),
  email: z.string(),
  newsletter: z.boolean(),
});

export const ProfilePage = () => {
  const form = useForm({
    schema: profileSchema,
    initialValues: { username: "", email: "", newsletter: false },
    handler: (values) => save(values),
  });

  return (
    <AutoForm
      form={form}
      icon="cog"
      title="Account profile"
      autoGroup
      disabledIfPristine
    />
  );
};
```

`autoGroup` derives field groups from the schema shape; pass `groups` instead to
lay them out yourself.

### Settings cards

`layout="row"` renders the same shape as the `SettingsSection` / `SettingsRow`
kit rather than an approximation of it: each group becomes a bordered card of
divided rows, label and help on the left, control on the right, and the action
bar is the card's own last row. Each group carries its own `title` and
`description`, rendered through the same `SettingsHeading` the kit uses.

```tsx
<AutoForm
  form={form}
  layout="row"
  disabledIfPristine
  groups={[
    {
      title: "Name",
      description: "How you are identified to other people.",
      fields: ["username", "firstName", "lastName"],
    },
  ]}
/>
```

So a settings card whose rows are all form fields should be an `AutoForm`.
Reach for `SettingsSection` directly for the rows that are _not_ fields - an
avatar picker, a read-only value, a lone button.

Add `autoSave` to commit on change instead, which hides the action bar. Text
fields still never commit on keystroke: they commit on Enter, or on the inline
tick that appears in the input once the field is dirty.

## Surfaces

A screen is built from four surfaces, and each has one spelling. Reach for the
name, never a hand-mixed background:

| Surface | Class                                      | For                                                                                                                       |
| ------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| page    | `bg-background`                            | The page a route renders, which `AppShell` draws as a rounded card inside the frame                                       |
| card    | `bg-card`                                  | Content set apart on the page: a card, a panel, a dialog                                                                  |
| chrome  | `chrome`, plus `chrome-closed` when sticky | What frames content: a filter bar, a toolbar, a tab strip, a table's header and footer, a menu's header                   |
| frame   | `bg-sidebar`                               | The application shell around the page: the sidebar and the margin around the page card. `AppShell` draws it, a page never |

`chrome` is `bg-muted` under a one-pixel bevel line inset along the top edge.
With the border that closes that edge, the pair reads as a fold, so the band
looks raised out of the page rather than painted onto it. `DataTable`'s filter
bar, sticky header and footer, `PlateTabBar` and `PermissionMatrix` all wear
it, and an application's own bar over a board or a report should too:

```tsx
<div className="chrome flex flex-wrap items-center gap-2 border-b px-4 py-2">
  {filters}
</div>
```

- `chrome` draws no border of its own: keep the call site's `border`,
  `border-b` or rounding. Its top edge is closed by that border, or by the one
  of the element above it.
- `chrome-closed` adds a border line inset along the bottom edge, for a sticky
  band whose real bottom border would scroll away with the rows under it.
- A field inside a chrome bar takes `bg-background`, so it reads as an input
  sitting on the bar rather than a hole in it.
- A translucent wash over a card (`bg-card/30`, `bg-muted/50`) is not chrome.
  It renders a few percent off the card in light mode, the same colour in dark
  mode, and has no fold: a bar wearing one reads as the top of the content.
- A `bg-*` class after `chrome` replaces its background and keeps the bevel,
  which is how `DataTable`'s `chromeClassName` lets the surface beneath show
  through.

## Layout & scrolling

Bounded application shells rely on a single scroll owner per view so headers,
tab bars, and table toolbars stay pinned without producing nested scrollbars or
clipping content at the viewport edge:

- **`AppShell` (`fill`)**: With `fill={true}`, `<main>` is a bounded flex
  column (`flex min-h-0 flex-1 flex-col overflow-hidden`) that hands the exact
  remaining height to its child route. Without `fill`, `<main>` scrolls itself
  (`overflow-auto`).
- **`PlateLayout` (`scroll`)**: Its root is `overflow-hidden`. By default
  (`scroll={true}`), the body wrapper owns vertical scrolling (`min-h-0 flex-1
  overflow-y-auto` with `tabIndex={0}` for keyboard scrolling). Passing
  `scroll={false}` turns that wrapper into a non-scrolling flex column and
  silently clips any child that does not supply its own bounded scroller. On
  multi-tab layouts, key `scroll` per active tab (`scroll={active !== ...}`)
  rather than hardcoding `scroll={false}` across every tab.
- **`AccountPage`**: `variant="form"` renders a keyboard-focusable scrolling
  column (`min-h-0 flex-1 overflow-y-auto`) around a centred form body - use it
  only inside a non-scrolling parent (`AppShell fill` or `PlateLayout
  scroll={false}`), never inside a scrolling `PlateLayout` (which creates double
  scrollbars). `variant="table"` does not scroll; it forwards the bounded height
  to a `DataTable`.
- **`DataTable`**: Pair `<DataTable className="min-h-0 flex-1" />` with a
  non-scrolling bounded parent (`AccountPage variant="table"` inside `AppShell
  fill` or `PlateLayout scroll={false}`) so the toolbar and footer stay fixed
  while the table body scrolls inside its own keyboard-focusable container.

## The top of a page

`AppShell`'s header is 56px and `PlateLayout`'s folder tabs 52px. An app that
wants that room for its content asks for the slim version of both:

- **`AppShell`**: `topbarDense` makes the header 48px from `md` up, on the card
  surface. `topbarIcon` draws the open section's sidebar tile before the
  breadcrumb, `topbarStart` takes a control for the whole page after it, and
  `topbarCenter` is centred on the header, such as a search bar. It shows while
  the header is at least 48rem wide; give the icon that replaces it below that
  the `@3xl/topbar:hidden` class.
- **`PlateLayout`**: `tabsVariant="pill"` is one 40px bar on that same surface,
  with the page's background under it. Folder tabs take that surface too under a
  dense header, so header and tabs read as one bar. With no `plate`, `title` names the page
  for a screen reader.

In both looks the page's facts and actions go at the end of the tabs, in
`tabsActions`, and take a line of their own where they do not fit.

Leave `tabsVariant` out and the active theme decides: `tabs: "pill"` or
`tabs: "folder"` on its entry in `uiThemeListAtom` (`alepha/react/ui`), folder
tabs when it says nothing. The server renders the default theme's look, so on a
server-rendered page a visitor with another theme sees it change at hydration.

## Markdown, and diagrams in it

`MarkdownView` renders markdown as formatted prose. Raw HTML is always escaped
to text, never promoted to markup: it renders content authored by one user to
another, so a live raw tag would be an injection point on every surface built on
this package.

### Spoilers

`||text||` renders as a covered box that reveals on click, on Enter or on
Space. Discord's syntax, and Discord's behaviour: inline markdown inside it
survives (`||see [the docs](/d) **now**||` hides a link and a bold word, not
the text of them), a code span and a fence keep their pipes literally, and an
unterminated `||` renders as the two characters that were typed rather than
swallowing the rest of the paragraph. A pair cannot cross a paragraph break.

⚠️ **It is not a security feature, and must never be described as one.** The
covered text is in the DOM from the first paint - the box is a colour, not an
absence - and it is also in the raw markdown, in an export, in whatever an API
or an MCP tool serves, and in any search snippet built from the source. It
hides a plot point from a reader's eye. It does not store a secret, and the
same words go in any UI that explains it.

A revealed spoiler stays revealed: re-hiding on blur would make it unreadable
with a keyboard, since reading what is around it is exactly what a reader does
next.

### Diagrams

A ` ```mermaid ` fence containing a **`flowchart`** or a **`sequenceDiagram`**
is drawn as an SVG diagram instead of a code block. The renderer is in-house
rather than mermaid itself: mermaid is roughly 500-900 kB gzip in a browser and
cannot run without a DOM, because it measures text in a hidden element. Here the
only imported piece is `graphre` (dagre in TypeScript, ~15.5 kB gzip), and only
the flowchart uses it; parsing, text measurement and drawing are ours. The whole
thing is one lazy chunk of about 22 kB gzip, imported only when a document
actually contains a fence, so a document with no diagram pays nothing.

The two are separate pipelines that share only the text metrics and the theming.
A flowchart has to be ranked, which is what `graphre` does; a sequence diagram
has both axes decided by the source - participants left to right in declaration
order, rows top to bottom in statement order - so its layout is arithmetic with
no library at all.

Drawing it ourselves is what makes the diagram look like the app: the SVG uses
`--card`, `--border`, `--muted-foreground` and `--muted`, so dark mode works
with no second palette and no theme prop.

The syntax is mermaid's so a document stays portable to GitHub, Obsidian and
anywhere else, but only a subset is drawn.

### Flowcharts

|             |                                                                                                                                                                             |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Header      | `flowchart` / `graph`, `TD` `TB` `LR` `RL` `BT`                                                                                                                             |
| Nodes       | `[rect]` `(rounded)` `{diamond}` `((circle))`; `([ ])` `[[ ]]` `[( )]` `{{ }}` `> ]` `[/ /]` `[\ \]` `((( )))` are consumed and mapped onto those four                      |
| Edges       | `-->` `---` `-.->` `==>` `<-->`; `--o` and `--x` parse, but the emitter has one end marker, so they draw the same arrowhead as `-->` rather than mermaid's circle and cross |
| Edge labels | both `-->\|text\|` and `-- text -->`                                                                                                                                        |
| Structure   | chains `A --> B --> C`, fans `A & B --> C`, nested `subgraph`                                                                                                               |
| Text        | `<br/>` becomes a line break; quoted and backtick-quoted labels                                                                                                             |

⚠️ **A node label must not contain a link operator.** The statement is scanned
for links before anything knows where the labels are, so a `--`, `==` or `-.`
sequence inside `[...]` is read as an edge and the label is cut. `A[--o]` yields
an empty `A` and a bogus node named `]`; `A[pre--post]` truncates to `pre`.
Quoting does NOT protect it - `A["-->"]` is damaged identically, because
`splitOnLinks` runs with no quote awareness. A single hyphen (`A[well-known]`)
is safe. There is no escape that works today, and the failure is silent: the
graph still draws, with the wrong text.

### Sequence diagrams

|              |                                                                                                                                                       |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Participants | `participant A`, `participant A as Alice`, `actor U` (an actor draws a stick figure); declared implicitly by first use, in order of appearance        |
| Arrows       | `->` `-->` `->>` `-->>` `-x` `--x` `-)` `--)`; the double hyphen dashes the line, and the four heads (none, filled, cross, open) are drawn distinctly |
| Activation   | `->>+` / `-->>-` and `activate` / `deactivate` parse and are DISCARDED - activation bars are not drawn                                                |
| Notes        | `Note left of A:`, `Note right of A:`, `Note over A:`, `Note over A,B:`                                                                               |
| Fragments    | `alt` / `else` / `opt` / `loop`, nested, each closed by `end`                                                                                         |
| Other        | `autonumber` (including `autonumber 10 10`), self-messages, `<br/>` line breaks                                                                       |

A sequence diagram keeps its natural width in a horizontal scroll frame rather
than scaling into the prose column. A flowchart is roughly as tall as it is wide
and shrinks gracefully; a sequence diagram's width comes from its participant
count with nothing to wrap, so scaling eight lifelines into a phone column puts
the labels at around 5px with no way for the reader to recover. The frame is
focusable and carries an accessible name, because a scroll container that cannot
take focus cannot be scrolled from a keyboard.

Two constructs are refused rather than approximated. `par`, `critical`, `break`,
`create` and `destroy` send the WHOLE diagram back to the code block: drawing
`par` branches one under the other would assert an ordering that is false, and
silently wrong output about a protocol is worse than no output. `rect`, `box`,
`links`, `link`, `menu` and `style` are skipped in silence, being decorative.

### Everything else

Degrades to the code block it renders as today, silently: `classDiagram`,
`gantt` and mindmaps are not drawn, `style` and `classDef` are ignored (the
theme picks the colours), and a malformed diagram, a parse failure, a graph past
the 200-node / 400-edge cap or a sequence diagram past the 30-participant /
300-row cap all render the plain fence rather than an error.

The font is pinned rather than inherited. Layout needs node sizes before it can
place anything, and node width comes from a generated per-character width table
measured against Inter at one size; inheriting the surrounding face would make
text and box disagree, differently on every surface.

## API explorer

`alepha/server/swagger` serves the OpenAPI document and nothing else
(`$swagger`, at `/docs/json`). `@alepha/ui/swagger` is the viewer:

```ts
import { $uiSwagger } from "@alepha/ui/swagger";
import { $swagger } from "alepha/server/swagger";

class App {
  openapi = $swagger({ info: { title: "Shop API", version: "1.0.0" } });
  docs = $uiSwagger();
}
```

`$uiSwagger()` mounts a page at `/docs` reading `/docs/json` (`path`, `spec`,
`title`, `name`, `signIn` and `use` change that). The page is its own lazy
chunk, so an app pays for it only when someone opens it. It shows:

- the operations by tag, with a search over method, path, summary and action
  name, an operation linkable by its hash (`/docs#createOrder`);
- each operation in full: parameters, request body, responses and a tree of
  their schemas, plus what Alepha declared about it from the `x-alepha-*`
  extensions (the action, the roles and permissions it requires, its
  middlewares, declared errors, timeout);
- a **Try it** form built from the schemas with the `Control` components: a
  field per parameter, the body field by field or as raw JSON, a file input
  per binary part of a multipart body. The response shows its status, time,
  size, headers and body, and a streamed body (server-sent events, a chunked
  download) as it arrives;
- whether the viewer may call each gated operation: sign in first, allowed,
  or not allowed, read from the signed-in user's action registry (the answer
  `useAuth().has()` gives).

Requests go out as the viewer: same-origin, the browser sends the session
cookie and the server turns it into the `Authorization` it checks, with no
token to paste. The **Credentials** panel takes a bearer token or API key to
send instead, for an app without sign-in or to call as another principal; it
is kept in memory until the page reloads.

The document is read in the browser, never by a page loader: on a Worker, a
server render fetching its own origin is a self-subrequest, which fails. On
Cloudflare with `run_worker_first`, list `/docs/json` so the request reaches
the worker.

Guard the page with `use: [$secure({ roles: ["admin"] })]` when only the
team should see it, and remember that the document is a route of its own:
`$swagger` does not hide it. The components (`SwaggerExplorer`,
`SwaggerOperationView`, `SwaggerTryIt`, `OpenApiSpec`, ...) are exported for
an app that lays the explorer out itself.

## Command palette

`@alepha/ui/command` is Base UI's `Autocomplete`, rendered inline: a search
input over a list that stays on screen. It is **data-driven**. The root takes
every row as `items` (flat, or in groups shaped `{ items, ...yours }`), ranks
them against the query, and hands `CommandList` what is left, best first,
through a function child:

```tsx
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@alepha/ui/command";

<CommandDialog open={open} onOpenChange={setOpen}>
  <Command<Page>
    items={groups}
    itemToStringValue={(page) => `${page.section} ${page.label}`}
  >
    <CommandInput placeholder="Search…" />
    <CommandEmpty>No results.</CommandEmpty>
    <CommandList>
      {(group: PageGroup) => (
        <CommandGroup key={group.key} items={group.items} heading={group.label}>
          {(page: Page) => (
            <CommandItem key={page.href} value={page} onClick={() => go(page)}>
              {page.label}
            </CommandItem>
          )}
        </CommandGroup>
      )}
    </CommandList>
  </Command>
</CommandDialog>;
```

The ranking is cmdk's fuzzy subsequence scorer, ported (`commandScore`, also
exported): a match at the start of a word beats one inside a word, and a short
string beats a long one with the same match. The first row is always
highlighted, so Enter runs the best match. Results that arrive already ranked,
from a server for instance, take `mode="none"`, which shows `items` as given.

The palette was on cmdk until 0.30.0, which read each row from its children.
The part names are the same; what a row carried moved to the root:

| cmdk                                    | now                                                                                                          |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `CommandItem value="…"`                 | `CommandItem value={item}`, the item from `items`; the text it is found by is the root's `itemToStringValue` |
| `CommandItem keywords={[…]}`            | append them in `itemToStringValue`: the scorer read `value` and `keywords` as one string                     |
| `CommandItem onSelect`                  | `CommandItem onClick`, which also runs on Enter                                                              |
| rows written as children of the list    | `items` on `Command`, drawn by a function child of `CommandList` or `CommandGroup`                           |
| `Command shouldFilter={false}`          | `Command mode="none"`                                                                                        |
| `Command filter={(value, search) => n}` | `Command filter={(item, query, itemToString) => n}`, a score: 0 hides, higher first                          |
| `CommandInput value` / `onValueChange`  | `Command value` / `onValueChange`                                                                            |
| `CommandEmpty` inside `CommandList`     | `CommandEmpty` beside it, before the list                                                                    |
| `data-selected` on the keyboard row     | `data-highlighted`                                                                                           |

## Two-choice dialogs

`ChoiceDialog` presents two mutually exclusive paths inside one modal (for example creating a new resource or attaching an existing one) using a two-card `radiogroup` selector at the top and the active path's content beneath it. Disabled paths (such as those gated by permissions) remain visible with an optional `disabledReason`, and the dialog automatically defaults to the first enabled choice.

## Accessibility

The kit is built on Base UI and is tested against WCAG 2.2 AA: axe on every component family under jsdom and on every showcase page in Chromium in light, dark and colour-blind mode, keyboard and focus specs on the overlays and the hand-built widgets, and pinned accessibility-tree snapshots. The [accessibility guide](/docs/guides-frontend-accessibility) says, family by family, what each layer covers, what is not tested, the known gaps, and what stays the application's to do.

## Adding a component

The package owns every file in it: there is no registry to pull from and no
generator to run. A new primitive is written by hand in `src/core/`, one file
per family, named after it (`DropdownMenu.tsx` holds the menu and all its
parts), and re-exported from `src/core/index.ts`. An upstream component
(shadcn's, Base UI's own examples) is a fine starting point, copied in and then
edited like any other file here: `cn` comes from `./utils.ts`, and a
`data-slot` attribute on each part keeps it addressable from `styles.css`.

## Module

The primitives every Alepha interface is built from.

Buttons, inputs, cards, dialogs, sheets, menus, tooltips, the sidebar and the
rest of the Base UI + Tailwind primitives, each file exporting its whole
family. Beside them, the small pieces every surface reaches for: `cn` for
class merging, `useToast` with its `Toaster`, `useDialog` with its
`DialogProvider`, `useClipboard` with `CopyButton`, `useOptimisticWrite`
alongside `useUndoable`, `SecretReveal`, `SecretRevealDialog`,
`ChoiceDialog`, `DirectionProvider` for Base UI's reading direction, `useIsMobile`,
`TimeAgo`, `UserAvatar`, `BrandIcon`, `FileImage`, `PaneRail`,
`PageOutline` for an "on this page" rail, `FilterSlot`, and `Highlight` to
mark what a search matched in a text.

Imports nothing from another `@alepha/ui` module, so
`import { Button } from "@alepha/ui"` never pulls in a form, a table or a
shell. Load the stylesheet once, at the app's entry: `@alepha/ui/styles.css`.

## API Reference

### React Hooks

- [`useClipboard`](https://alepha.dev/docs/reference-react-hooks-useclipboard) - Copy text to the system clipboard with timed visual feedback, per-key state
- [`useDialog`](https://alepha.dev/docs/reference-react-hooks-usedialog) - Imperative dialog API. Returns an object with:
- [`useIsMobile`](https://alepha.dev/docs/reference-react-hooks-useismobile) - The shadcn version this started from seeds `undefined` and fills it in from
- [`useOptimisticWrite`](https://alepha.dev/docs/reference-react-hooks-useoptimisticwrite) - An optimistic write with no Undo window: the screen changes in the click's
- [`useToast`](https://alepha.dev/docs/reference-react-hooks-usetoast) - Imperative toast hook. Requires a `<Toaster />` mounted somewhere in
- [`useUndoable`](https://alepha.dev/docs/reference-react-hooks-useundoable) - Optimistic writes with an Undo toast.
