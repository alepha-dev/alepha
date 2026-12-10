# BunWebSocketServerProvider

## Import

```typescript
import { BunWebSocketServerProvider } from "alepha/websocket";
```

## Overview

Native Bun WebSocket server provider, wired directly into `Bun.serve` via
`BunHttpServerProvider`.

Registers its upgrade and socket callbacks on `alepha.store` under
`"alepha.bun.websocket"` during `configure` - before `BunHttpServerProvider`'s
`priority: "first"` start hook creates the Bun server - so both `$websocket`
and `$room` endpoints run natively on `Bun.serve` with zero `ws` dependency.
