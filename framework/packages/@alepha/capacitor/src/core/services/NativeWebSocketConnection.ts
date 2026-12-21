import { $inject } from "alepha";
import {
  type TWSObject,
  WebSocketChannelConnection,
  WebSocketProtocol,
  type WebSocketTarget,
} from "alepha/websocket";

import { CapacitorConfigProvider } from "../providers/CapacitorConfigProvider.ts";
import { NativeSession } from "./NativeSession.ts";

/**
 * A channel's connection inside a native shell: opened on the shell's API,
 * signed in with the session's token.
 *
 * - The page is served by the WebView itself (`capacitor://localhost`), so a
 *   channel that names no URL of its own goes to the config's `apiUrl`.
 * - The WebView holds no cookie of that origin and a browser's `WebSocket`
 *   sets no header, so the token is offered as a subprotocol
 *   (`WebSocketProtocol`), never in the URL.
 * - It is read again at every connect, refreshed when it is about to expire:
 *   a phone wakes up long after the last one died.
 * - A channel that names another host gets no token.
 *
 * Installed by `AlephaCapacitor` in a native shell.
 */
export class NativeWebSocketConnection<
  TClient extends TWSObject,
  TServer extends TWSObject,
> extends WebSocketChannelConnection<TClient, TServer> {
  protected readonly config = $inject(CapacitorConfigProvider);
  protected readonly session = $inject(NativeSession);
  protected readonly protocol = $inject(WebSocketProtocol);

  protected override async target(url: string): Promise<WebSocketTarget> {
    const apiUrl = this.config.get()?.apiUrl;
    if (!apiUrl) {
      return { url };
    }
    const api = new URL(apiUrl);
    const asked = new URL(url);
    if (!this.options.url) {
      asked.protocol = api.protocol === "https:" ? "wss:" : "ws:";
      asked.host = api.host;
      // `host` leaves the port alone when the new one names none.
      asked.port = api.port;
    }
    if (asked.host !== api.host) {
      return { url };
    }
    const token = await this.session.accessToken();
    return {
      url: asked.href,
      protocols: token ? this.protocol.offer(token) : undefined,
    };
  }
}
