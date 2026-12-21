# useInboxTabBadge

## Import

```typescript
import { useInboxTabBadge } from "@alepha/ui/shell";
```

## Overview

Show the inbox's unread count (`inboxUnreadAtom`) on the browser tab:
a `(N) ` title prefix and a badged favicon, cleared when it drops to zero.

`ButtonInbox` holds it by default. An app that wants the badge on pages
without the bell mounts `<InboxTabBadge />` once at its root and passes
`tabBadge={false}` to its bells, so there is one owner.
