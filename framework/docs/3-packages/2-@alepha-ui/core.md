# @alepha/ui - Core

Shared Base UI and Tailwind components for Alepha apps. Edited directly; bugfixes propagate via normal dep updates.

## Installation

```bash
npm install @alepha/ui
```

## Overview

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

- [`useClipboard`](/docs/reference-react-hooks-useclipboard) - Copy text to the system clipboard with timed visual feedback, per-key state
- [`useDialog`](/docs/reference-react-hooks-usedialog) - Imperative dialog API. Returns an object with:
- [`useIsMobile`](/docs/reference-react-hooks-useismobile) - The shadcn version this started from seeds `undefined` and fills it in from
- [`useOptimisticWrite`](/docs/reference-react-hooks-useoptimisticwrite) - An optimistic write with no Undo window: the screen changes in the click's
- [`useToast`](/docs/reference-react-hooks-usetoast) - Imperative toast hook. Requires a `<Toaster />` mounted somewhere in
- [`useUndoable`](/docs/reference-react-hooks-useundoable) - Optimistic writes with an Undo toast.
