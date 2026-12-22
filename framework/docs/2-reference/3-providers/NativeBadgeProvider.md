# NativeBadgeProvider

## Import

```typescript
import { NativeBadgeProvider } from "@alepha/capacitor/core";
```

## Overview

The icon's number over `@capawesome/capacitor-badge`, on iOS only: Android
has no such number, its launchers show a dot of their own for a
notification that waits.

Talks to the registered native `Badge` plugin through `registerPlugin`, so
an app that does not install it never hits a bundler resolution error and
`isAvailable()` is `false`.
