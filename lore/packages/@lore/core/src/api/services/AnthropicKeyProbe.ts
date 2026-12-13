import { $inject, Alepha } from "alepha";

import type { AccountVerification } from "./AccountProviderRegistry.ts";

/**
 * Asks Anthropic whether an API key works (#Q5116): one
 * `GET /v1/models?limit=1`, the cheapest authenticated call there is, which
 * spends no tokens. 200 is `active`; 401 or 403 is `invalid`, with
 * Anthropic's own message; anything else (a 429, a 5xx, a timeout, no
 * network) is `inconclusive`, so a key is never called bad because Anthropic
 * could not be reached.
 *
 * ⚠️ **The key is an argument.** It is never stored on this class and never
 * logged: there is no logger here, and a failed request is reduced to its
 * outcome rather than thrown, so no stack trace carries the header.
 *
 * The endpoint is `https://api.anthropic.com`, or `LORE_ANTHROPIC_API_URL`
 * when set: a spec points it at a fake. A spec that sets nothing never
 * reaches Anthropic: the key reads `active` unchecked, as before this probe.
 */
export class AnthropicKeyProbe {
  public static readonly API_BASE = "https://api.anthropic.com";
  public static readonly API_VERSION = "2023-06-01";

  /**
   * How long the check may take: it runs while somebody waits on the
   * account dialog.
   */
  public static readonly TIMEOUT_MS = 10_000;

  protected readonly alepha = $inject(Alepha);

  /**
   * What Anthropic says of this key; `active` unasked in a spec with no fake
   * endpoint.
   */
  public async check(key: string): Promise<AccountVerification> {
    const base = this.base();
    if (!base) return { status: "active" };
    let response: Response;
    try {
      response = await globalThis.fetch(`${base}/v1/models?limit=1`, {
        method: "GET",
        headers: {
          "x-api-key": key,
          "anthropic-version": AnthropicKeyProbe.API_VERSION,
          accept: "application/json",
        },
        signal: AbortSignal.timeout(AnthropicKeyProbe.TIMEOUT_MS),
      });
    } catch {
      return {
        status: "inconclusive",
        message: "Anthropic could not be reached to check this key",
      };
    }
    if (response.ok) {
      await response.body?.cancel().catch(() => {});
      return { status: "active" };
    }
    const said = await this.messageOf(response);
    if (response.status === 401 || response.status === 403) {
      return {
        status: "invalid",
        message: `Anthropic refused this key${said ? `: ${said}` : ""}`,
      };
    }
    return {
      status: "inconclusive",
      message: `Anthropic answered ${response.status} when checking this key${said ? `: ${said}` : ""}`,
    };
  }

  /**
   * The endpoint to ask, or undefined in a spec that named none.
   */
  protected base(): string | undefined {
    const value = (this.alepha.env as Record<string, unknown>)
      .LORE_ANTHROPIC_API_URL;
    const configured = typeof value === "string" ? value.trim() : "";
    if (configured) return configured.replace(/\/+$/, "");
    return this.alepha.isTest() ? undefined : AnthropicKeyProbe.API_BASE;
  }

  /**
   * Anthropic's error message (`{ error: { message } }`), cut short.
   */
  protected async messageOf(response: Response): Promise<string | undefined> {
    try {
      const body = (await response.json()) as {
        error?: { message?: unknown };
      };
      const message = body?.error?.message;
      return typeof message === "string" && message.trim()
        ? message.trim().slice(0, 200)
        : undefined;
    } catch {
      return undefined;
    }
  }
}
