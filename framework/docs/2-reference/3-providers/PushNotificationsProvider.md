# PushNotificationsProvider

## Import

```typescript
import { PushNotificationsProvider } from "@alepha/capacitor/core";
```

## Overview

Push notifications for a Capacitor native shell.

The base implementation is a safe no-op for plain browser builds. Inside a
native shell, `AlephaCapacitor` substitutes
`NativePushNotificationsProvider`. In specs, substitute
`MemoryPushNotificationsProvider`.
