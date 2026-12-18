# NotificationPushChannel

## Import

```typescript
import { NotificationPushChannel } from "alepha/api/notifications";
```

## Overview

Push notification channel (`channel = "push"`).

Delivers to every active device registered for the recipient in
`notification_devices`. Reuses `NotificationInboxRecipientProvider` to
map `contact` (e.g. email) to `userId`, so apps that already provide an
inbox recipient resolver get push resolution for free.

When a user has no registered devices, `unavailable()` returns
`no-push-devices`, writing a clean `skipped` receipt with zero retries.
When a single device token is reported invalid (`PushTokenInvalidError`),
that token row is deleted immediately without suppressing the user's other
devices.
