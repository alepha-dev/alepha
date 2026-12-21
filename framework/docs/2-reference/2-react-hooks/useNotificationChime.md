# useNotificationChime

## Import

```typescript
import { useNotificationChime } from "@alepha/ui/shell";
```

## Overview

The container's `NotificationChime`.

A started container that did not register it (`alepha.with(NotificationChime)`
before start) is locked, and injecting would throw: the handle then does
nothing, so a component playing a chime never breaks an app without one.
