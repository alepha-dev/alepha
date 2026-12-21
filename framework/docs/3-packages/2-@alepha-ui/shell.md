# @alepha/ui - Shell

## Installation

```bash
npm install @alepha/ui
```

## Overview

Application shells and their chrome.

`$pageNav` declares a page that appears in a shell's sidebar, for an app
that hangs its pages off its OWN layout rather than the admin shell's
(`$pageAdmin` is the same thing already parented to `AdminRouter`).

`AppShell` is the sidebar-and-header frame of an application and `NavShell`
the page-tree variant with its `Spotlight` search. `PlateLayout`,
`DetailLayout` and `ConfigLayout` frame a page, `AppActions` a toolbar.
`ButtonDark`, `ButtonVision`, `ButtonTheme`, `ButtonLanguage`,
`ButtonInbox` and `ButtonUser` are the header buttons, and
`ButtonSettings` is the account button with language, theme, display mode
and colour-blind mode folded into its menu once signed in.
`ActionErrorToaster` turns a failed action into a toast.
`NotificationChime` plays a notification sound once across the tabs of
the origin.

## API Reference

### Primitives

- [`$pageNav`](/docs/reference-primitives-$pagenav) - `$page` sugar for shell pages: declares the page's `nav` metadata and its

### React Hooks

- [`useDetailTab`](/docs/reference-react-hooks-usedetailtab) - Binds a detail page's selected tab to `?tab=<key>`.
- [`useInboxTabBadge`](/docs/reference-react-hooks-useinboxtabbadge) - Show the inbox's unread count (`inboxUnreadAtom`) on the browser tab:
- [`useNavCrumbs`](/docs/reference-react-hooks-usenavcrumbs) - Replace a detail page's breadcrumb with crumbs of its own.
- [`useNotificationChime`](/docs/reference-react-hooks-usenotificationchime) - The container's `NotificationChime`.
