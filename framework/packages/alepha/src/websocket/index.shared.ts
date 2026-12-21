export * from "./errors/WebSocketError.ts";
export * from "./interfaces/RoomInterfaces.ts";
export * from "./interfaces/WebSocketInterfaces.ts";
export * from "./interfaces/WebSocketTarget.ts";
export * from "./primitives/$channel.ts";
export * from "./primitives/$room.ts";
export * from "./primitives/$websocket.ts";
export * from "./providers/RoomEngine.ts";
export * from "./providers/WebSocketServerProvider.ts";
export * from "./schemas/websocketClientEnvSchema.ts";
export * from "./services/RoomManager.ts";
export * from "./services/WebSocketClient.ts";
export * from "./services/WebSocketProtocol.ts";
export * from "./services/WebSocketTopicService.ts";
export * from "./websocketOptions.ts";

// ---------------------------------------------------------------------------------------------------------------------

declare module "alepha" {
  interface Hooks {
    /**
     * Fires when a WebSocket connection is established
     */
    "websocket:connected": {
      connectionId: string;
      path: string;
    };

    /**
     * Fires when a WebSocket connection is closed
     */
    "websocket:disconnected": {
      connectionId: string;
      path: string;
      code?: number;
      reason?: string;
    };

    /**
     * Fires when a WebSocket message is received
     */
    "websocket:message:received": {
      connectionId: string;
      path: string;
      message: any;
    };

    /**
     * Fires when a WebSocket error occurs
     */
    "websocket:error:reported": {
      connectionId: string;
      path: string;
      error: Error;
    };
  }
}
export * from "./providers/WebSocketHost.ts";
