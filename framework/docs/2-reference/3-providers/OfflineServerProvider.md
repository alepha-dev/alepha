# OfflineServerProvider

## Import

```typescript
import { OfflineServerProvider } from "alepha/react/offline";
```

## Overview

The server side of `$serviceWorker` that is not a route.

- On `configure`, refuses a `$page` at the worker's or the shell's path: the
  route would answer one of them, and which one is not obvious.
- With `offlineOptions.enabled` off, each page render writes it into the
  page's state, so the browser of a window whose server turned it off
  (`@alepha/desktop`, where the setting lives in the server's container
  only) hydrates it and registers no worker.
- Otherwise, each page rendered for a request writes its private script
  even for a visitor who is signed out (`{}`): the browser's
  `OfflineUserStore` reads it to keep or forget the signed-in user.
