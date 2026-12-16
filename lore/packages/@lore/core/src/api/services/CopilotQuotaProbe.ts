import { $inject, Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";

import type { AccountQuotaWindow } from "../schemas/accountQuotaWindowSchema.ts";

/**
 * Asks GitHub how much of a Copilot account's month is spent (#Q5297): one
 * `GET /copilot_internal/user` with the account's own token, the call the
 * Copilot editors make to draw their usage bar. Its
 * `quota_snapshots.premium_interactions` names the month's allowance
 * (`entitlement`), what is left of it (`percent_remaining`), whether the
 * plan pays past it (`overage_permitted`), and `quota_reset_date_utc` the
 * first of the next month.
 *
 * Kept as the account's `monthly` window, its fields named as a Claude
 * window's: `rejected` once nothing is left and the plan does not pay past
 * it, which refuses the account's jobs until the reset.
 *
 * The endpoint is undocumented: anything but a 200 with that shape (a token
 * it does not accept, an unlimited plan, a plan with no allowance, no
 * network) is undefined, and the account keeps no bar. It never makes the
 * account `invalid`: Copilot CLI may take a token this endpoint refuses.
 *
 * ⚠️ **The token is an argument**, never stored here, never logged.
 *
 * The endpoint is `https://api.github.com`, or `LORE_COPILOT_API_URL` when
 * set: a spec points it at a fake. A spec that sets nothing never reaches
 * GitHub.
 */
export class CopilotQuotaProbe {
  public static readonly API_BASE = "https://api.github.com";
  public static readonly PATH = "/copilot_internal/user";
  public static readonly TIMEOUT_MS = 10_000;

  protected readonly alepha = $inject(Alepha);
  protected readonly dateTime = $inject(DateTimeProvider);

  /**
   * The account's `monthly` window, or undefined when GitHub says none.
   */
  public async read(token: string): Promise<AccountQuotaWindow[] | undefined> {
    const base = this.base();
    if (!base) return undefined;
    let body: unknown;
    try {
      const response = await globalThis.fetch(
        `${base}${CopilotQuotaProbe.PATH}`,
        {
          method: "GET",
          headers: {
            authorization: `Bearer ${token}`,
            accept: "application/json",
            "user-agent": "lore",
          },
          signal: AbortSignal.timeout(CopilotQuotaProbe.TIMEOUT_MS),
        },
      );
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        return undefined;
      }
      body = await response.json();
    } catch {
      return undefined;
    }
    const window = CopilotQuotaProbe.windowOf(
      body,
      this.dateTime.nowISOString(),
    );
    return window ? [window] : undefined;
  }

  /**
   * The `monthly` window a `copilot_internal/user` answer says, or
   * undefined for an unlimited plan, one with no allowance, or any other
   * shape.
   */
  public static windowOf(
    body: unknown,
    seenAt: string,
  ): AccountQuotaWindow | undefined {
    if (!body || typeof body !== "object") return undefined;
    const user = body as Record<string, any>;
    const premium = user.quota_snapshots?.premium_interactions;
    if (!premium || typeof premium !== "object") return undefined;
    if (premium.unlimited === true) return undefined;
    if (typeof premium.entitlement !== "number" || premium.entitlement <= 0) {
      return undefined;
    }
    const remaining = premium.percent_remaining;
    if (typeof remaining !== "number" || !Number.isFinite(remaining)) {
      return undefined;
    }
    const utilization = Math.min(1, Math.max(0, (100 - remaining) / 100));
    const overage = premium.overage_permitted === true;
    const reset =
      typeof user.quota_reset_date_utc === "string"
        ? Date.parse(user.quota_reset_date_utc)
        : Number.NaN;
    return {
      window: "monthly",
      status:
        utilization >= 1 && !overage
          ? "rejected"
          : utilization >= 0.9
            ? "allowed_warning"
            : "allowed",
      utilization,
      ...(Number.isFinite(reset) && reset > Date.parse(seenAt)
        ? { resetsAt: new Date(reset).toISOString() }
        : {}),
      ...(overage && utilization >= 1 ? { overage: true } : {}),
      seenAt,
    };
  }

  /**
   * The endpoint to ask, or undefined in a spec that named none.
   */
  protected base(): string | undefined {
    const value = (this.alepha.env as Record<string, unknown>)
      .LORE_COPILOT_API_URL;
    const configured = typeof value === "string" ? value.trim() : "";
    if (configured) return configured.replace(/\/+$/, "");
    return this.alepha.isTest() ? undefined : CopilotQuotaProbe.API_BASE;
  }
}
