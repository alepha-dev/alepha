/**
 * The `Sec-WebSocket-Protocol` header as a carrier for a session's token.
 *
 * A browser's `WebSocket` cannot set a header, and a client whose session is
 * not a cookie of the server's origin (a native shell) has nothing else to
 * send one in: a token in the URL ends up in access logs. The subprotocol
 * list is the one header the API lets a page fill.
 *
 * The client offers two names, `alepha` and `alepha.bearer.<token>`. The
 * server reads the token out of the second and answers with the first alone:
 * a browser fails the connection when the answer names no offered protocol,
 * and the token has no reason to travel back.
 */
export class WebSocketProtocol {
  /**
   * The protocol both sides speak, and the only one the server answers.
   */
  public static readonly NAME = "alepha";

  /**
   * What a token is prefixed with in the offered list.
   */
  public static readonly BEARER_PREFIX = "alepha.bearer.";

  /**
   * The protocols a client offers to open a socket as the token's user.
   *
   * A subprotocol is an HTTP token, so a credential holding `/`, `=` or a
   * space cannot travel this way; a JWT can.
   */
  public offer(token: string): string[] {
    return [
      WebSocketProtocol.NAME,
      `${WebSocketProtocol.BEARER_PREFIX}${token}`,
    ];
  }

  /**
   * The token a client offered, if any.
   */
  public tokenOf(header: string | undefined): string | undefined {
    const offered = this.parse(header).find((it) =>
      it.startsWith(WebSocketProtocol.BEARER_PREFIX),
    );
    return offered?.slice(WebSocketProtocol.BEARER_PREFIX.length) || undefined;
  }

  /**
   * The protocol to answer the handshake with: `alepha` when it was offered,
   * else the client's own first choice. Never the one holding a token.
   */
  public answer(header: string | undefined): string | undefined {
    const offered = this.parse(header);
    return offered.includes(WebSocketProtocol.NAME)
      ? WebSocketProtocol.NAME
      : offered.find((it) => !it.startsWith(WebSocketProtocol.BEARER_PREFIX));
  }

  protected parse(header: string | undefined): string[] {
    return (header ?? "")
      .split(",")
      .map((it) => it.trim())
      .filter((it) => it !== "");
  }
}
