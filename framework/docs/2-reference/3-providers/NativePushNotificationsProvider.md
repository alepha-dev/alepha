# NativePushNotificationsProvider

## Import

```typescript
import { NativePushNotificationsProvider } from "@alepha/capacitor/core";
```

## Overview

Push notifications over `@capacitor-firebase/messaging`.

Talks directly to the registered native `FirebaseMessaging` plugin via
`@capacitor/core`'s `registerPlugin`, so apps that do not install
`@capacitor-firebase/messaging` never hit a bundler resolution error and
`isAvailable()` cleanly returns `false`.
