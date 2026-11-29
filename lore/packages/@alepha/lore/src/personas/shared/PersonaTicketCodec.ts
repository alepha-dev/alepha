import {
  type PersonaTicket,
  personaTicketSchema,
} from "./personaTicketSchema.ts";

/**
 * Signs and verifies persona tickets: one format, one place (#E186). Lore
 * imports it to mint, `@alepha/lore/personas` to verify.
 *
 * `<base64url(JSON payload)>.<base64url(HMAC-SHA256(payload, key))>`, over
 * WebCrypto, so it runs the same on Node, Bun and workerd. The key is the
 * copy's `LORE_PERSONA_KEY`, which only Lore and that copy hold.
 *
 * Stateless: the replay check is the app's (its cache provider), the expiry
 * is checked here against the time the caller gives.
 */
export class PersonaTicketCodec {
  /**
   * How long a ticket lives, in seconds.
   */
  public static readonly TTL_SECONDS = 60;

  /**
   * A grace for a clock a few seconds apart between Lore and the copy.
   */
  public static readonly SKEW_SECONDS = 5;

  /**
   * The audience a key names: a short digest of it, so the copy can tell a
   * ticket meant for it without knowing its own name.
   */
  public async audienceOf(key: string): Promise<string> {
    return (await this.hmac("lore-persona-audience", key)).slice(0, 22);
  }

  /**
   * Sign a ticket's payload with the copy's key.
   */
  public async sign(ticket: PersonaTicket, key: string): Promise<string> {
    const payload = this.encode(
      new TextEncoder().encode(JSON.stringify(ticket)),
    );
    return `${payload}.${await this.hmac(payload, key)}`;
  }

  /**
   * The ticket, or why it is refused. `now` is in seconds.
   */
  public async verify(
    token: string,
    key: string,
    now: number,
  ): Promise<
    | { ok: true; ticket: PersonaTicket }
    | {
        ok: false;
        reason: "malformed" | "signature" | "audience" | "expired";
      }
  > {
    const dot = token.indexOf(".");
    if (dot <= 0 || token.length > 8_000) {
      return { ok: false, reason: "malformed" };
    }
    const payload = token.slice(0, dot);
    const signature = token.slice(dot + 1);
    if (!this.equals(signature, await this.hmac(payload, key))) {
      return { ok: false, reason: "signature" };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder().decode(this.decode(payload)));
    } catch {
      return { ok: false, reason: "malformed" };
    }
    const result = personaTicketSchema.safeParse(parsed);
    if (!result.success) return { ok: false, reason: "malformed" };
    const ticket = result.data as PersonaTicket;
    if (ticket.aud !== (await this.audienceOf(key))) {
      return { ok: false, reason: "audience" };
    }
    if (
      ticket.exp + PersonaTicketCodec.SKEW_SECONDS < now ||
      ticket.iat - PersonaTicketCodec.SKEW_SECONDS > now
    ) {
      return { ok: false, reason: "expired" };
    }
    return { ok: true, ticket };
  }

  protected async hmac(data: string, key: string): Promise<string> {
    const cryptoKey = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(key),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const signature = await crypto.subtle.sign(
      "HMAC",
      cryptoKey,
      new TextEncoder().encode(data),
    );
    return this.encode(new Uint8Array(signature));
  }

  /**
   * Constant time over the expected length.
   */
  protected equals(a: string, b: string): boolean {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) {
      diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    }
    return diff === 0;
  }

  protected encode(bytes: Uint8Array): string {
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary)
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
  }

  protected decode(text: string): Uint8Array {
    const base64 = text.replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  }
}
