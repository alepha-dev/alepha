import { $module, type Alepha } from "alepha";
import { AlephaServer } from "alepha/server";
import { AlephaTopic } from "alepha/topic";

import { $channel } from "./primitives/$channel.ts";
import { $room } from "./primitives/$room.ts";
import { $websocket } from "./primitives/$websocket.ts";
import { BunWebSocketServerProvider } from "./providers/BunWebSocketServerProvider.ts";
import { NodeWebSocketServerProvider } from "./providers/NodeWebSocketServerProvider.ts";
import { SocketWebSocketServerProvider } from "./providers/SocketWebSocketServerProvider.ts";
import { WebSocketServerProvider } from "./providers/WebSocketServerProvider.ts";
import { RoomManager } from "./services/RoomManager.ts";
import { WebSocketTopicService } from "./services/WebSocketTopicService.ts";

// ---------------------------------------------------------------------------------------------------------------------

export * from "./index.shared.ts";
export * from "./providers/BunWebSocketServerProvider.ts";
export * from "./providers/NodeWebSocketServerProvider.ts";
export * from "./providers/SocketWebSocketServerProvider.ts";

// ---------------------------------------------------------------------------------------------------------------------

/**
 * Real-time bidirectional communication.
 *
 * **Features:**
 * - WebSocket server definition
 * - Named communication channels
 * - Type-safe message handling
 * - Connection lifecycle management
 * - Room/channel grouping
 * - Browser compatibility
 *
 * @module alepha.websocket
 */
export const AlephaWebSocket = $module({
  name: "alepha.websocket",
  primitives: [$channel, $websocket, $room],
  services: [WebSocketServerProvider, RoomManager, WebSocketTopicService],
  variants: [
    SocketWebSocketServerProvider,
    NodeWebSocketServerProvider,
    BunWebSocketServerProvider,
  ],
  imports: [AlephaServer, AlephaTopic],
  register: (alepha: Alepha) => {
    alepha.with({
      provide: WebSocketServerProvider,
      use:
        alepha.isBun() && !alepha.isViteDev()
          ? BunWebSocketServerProvider
          : NodeWebSocketServerProvider,
    });
  },
});
