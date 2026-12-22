# BadgeProvider

## Import

```typescript
import { BadgeProvider } from "@alepha/capacitor/core";
```

## Overview

The number on the app's icon.

The base implementation does nothing: a plain browser has no icon to put it
on. Inside a native shell, `AlephaCapacitor` substitutes
`NativeBadgeProvider`. In specs, substitute
`MemoryBadgeProvider`.
