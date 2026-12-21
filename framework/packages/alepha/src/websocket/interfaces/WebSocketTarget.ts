/**
 * Where a channel connection opens its socket, and what it offers there.
 */
export interface WebSocketTarget {
  url: string;
  /**
   * The subprotocols offered in the handshake. Also how a client that has no
   * cookie sends its token, see `WebSocketProtocol`.
   */
  protocols?: string[];
}
