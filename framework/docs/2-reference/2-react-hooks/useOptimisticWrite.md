# useOptimisticWrite

## Import

```typescript
import { useOptimisticWrite } from "@alepha/ui";
```

## Overview

An optimistic write with no Undo window: the screen changes in the click's
own frame, the request leaves at once, and a failure puts the screen back.

Use when a write does not benefit from an Undo toast (for example, a delete
already guarded by a confirm dialog, or a status toggle whose inverse is in
the same menu) and should commit immediately rather than waiting for a toast
to close.

Call it straight from the click, not from inside a `useAction`: the change
must reach the screen in the click's own frame, and `useAction` awaits its
`react:action:begin` listeners before the handler starts.
