# SocketWebSocketServerProvider

## Import

```typescript
import { SocketWebSocketServerProvider } from "alepha/websocket";
```

## Overview

Shared in-process WebSocket server implementation for long-lived runtimes
(Node and Bun).

Owns endpoint and room registries, per-user connection limits, room engines,
topic fan-out, heartbeat ping/pong, observability hooks, and graceful
shutdown. Subclasses supply only the HTTP upgrade and transport socket
wiring.
