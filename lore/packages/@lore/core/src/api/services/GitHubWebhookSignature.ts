/**
 * Checks GitHub's `X-Hub-Signature-256` over a delivery's raw bytes (#Q4360,
 * #Q4364).
 *
 * The header is `sha256=<hex HMAC-SHA256 of the body, keyed on the webhook
 * secret>`. The check is WebCrypto's `verify`, which compares in constant
 * time, on the bytes received: a body parsed and serialized again is not
 * the body GitHub signed. Runs on Node and Bun alike.
 */
export class GitHubWebhookSignature {
  protected readonly encoder = new TextEncoder();
  protected verifyKeySecret?: string;
  protected verifyKeyPromise?: Promise<CryptoKey>;

  async verify(
    body: Uint8Array,
    header: string | undefined,
    secret: string,
  ): Promise<boolean> {
    const match = /^sha256=([0-9a-f]{64})$/i.exec((header ?? "").trim());
    if (!match || !secret) return false;
    const signature = new Uint8Array(32);
    for (let i = 0; i < 32; i++) {
      signature[i] = Number.parseInt(match[1].slice(i * 2, i * 2 + 2), 16);
    }
    const key = await this.verifyKey(secret);
    return await crypto.subtle.verify(
      "HMAC",
      key,
      signature,
      body as Uint8Array<ArrayBuffer>,
    );
  }

  /**
   * Cached HMAC-SHA256 verification key for `secret`: concurrent webhook bursts
   * share one `CryptoKey` instead of calling `crypto.subtle.importKey` on every
   * delivery, and secret rotation replaces it immediately (#Q5593).
   */
  protected async verifyKey(secret: string): Promise<CryptoKey> {
    if (this.verifyKeySecret === secret && this.verifyKeyPromise) {
      return await this.verifyKeyPromise;
    }
    const promise = this.importVerifyKey(secret).catch((error) => {
      if (this.verifyKeyPromise === promise) {
        this.verifyKeySecret = undefined;
        this.verifyKeyPromise = undefined;
      }
      throw error;
    });
    this.verifyKeySecret = secret;
    this.verifyKeyPromise = promise;
    return await promise;
  }

  protected async importVerifyKey(secret: string): Promise<CryptoKey> {
    return await crypto.subtle.importKey(
      "raw",
      this.encoder.encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"],
    );
  }

  /**
   * The header GitHub would send for `body`: for specs and fixtures.
   */
  async sign(body: Uint8Array | string, secret: string): Promise<string> {
    const bytes = typeof body === "string" ? this.encoder.encode(body) : body;
    const key = await crypto.subtle.importKey(
      "raw",
      this.encoder.encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const mac = new Uint8Array(
      await crypto.subtle.sign("HMAC", key, bytes as Uint8Array<ArrayBuffer>),
    );
    return `sha256=${Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("")}`;
  }
}
