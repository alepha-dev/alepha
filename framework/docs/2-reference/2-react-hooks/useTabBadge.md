# useTabBadge

## Import

```typescript
import { useTabBadge } from "alepha/react/head";
```

## Overview

Show an unread count on the browser tab while the component is mounted.

The title gets a `(N) ` prefix and the favicon a badge.

Each component holding the hook is an owner of its own; the most recently
registered owner is shown, and unmounting one hands the tab back to the
previous. `enabled: false` registers nothing, so an opted-out caller never
hides another owner's badge. A count of `0` or `undefined` shows nothing.

Without `AlephaReactHead` registered, and on the server, it does nothing.

```tsx
const Unread = (props: UnreadProps) => {
  useTabBadge(props.count, { faviconMode: "dot" });
  return null;
};
```
