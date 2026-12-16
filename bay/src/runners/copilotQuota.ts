/**
 * A Copilot account's monthly quota (#Q5257). Copilot CLI prints it nowhere
 * a job can read, and no longer records it in its session log, so Bay asks
 * the endpoint the CLI itself reads, `copilot_internal/user`, with the
 * job's account token, once the job has ended. Its
 * `quota_snapshots.premium_interactions` says how much of the month's
 * included allowance is left and when it resets. The endpoint is
 * undocumented: any failure is unknown (no line), never an error of the
 * job.
 */
export const COPILOT_USER_PATH = "/copilot_internal/user";

/**
 * The JSON-RPC method of the line Bay writes into an ACP job's log: an
 * extension notification (ACP reserves names starting with `_`), so a
 * transcript reader that knows nothing of it skips it as bookkeeping.
 */
export const COPILOT_QUOTA_METHOD = "_bay/quota";

export interface CopilotQuota {
  /** `allowed`, or `rejected` once spent with no overage permitted. */
  status: "allowed" | "rejected";
  /** From 0 to 1: the share of the month's included allowance used. */
  utilization: number;
  /** Epoch seconds. */
  resetsAt?: number;
  /** The plan pays past the allowance: spent refuses nothing. */
  overage: boolean;
}

/**
 * The API base for Copilot's own host: github.com's, or a GitHub
 * Enterprise host's (`runners:copilotHost`, data residency).
 */
export const copilotUserUrl = (host?: string | null): string => {
  const name = (host ?? "")
    .trim()
    .replace(/^https?:\/\//, "")
    .replace(/\/+$/, "");
  return name && name !== "github.com"
    ? `https://api.${name}${COPILOT_USER_PATH}`
    : `https://api.github.com${COPILOT_USER_PATH}`;
};

/**
 * The monthly window from `copilot_internal/user`'s answer, or undefined
 * when it has none worth a bar: unlimited, or no premium allowance at all
 * (a free plan's zero entitlement would read as spent).
 */
export const parseCopilotUser = (body: unknown): CopilotQuota | undefined => {
  if (!body || typeof body !== "object") return undefined;
  const record = body as Record<string, any>;
  const premium = record.quota_snapshots?.premium_interactions;
  if (!premium || typeof premium !== "object") return undefined;
  if (premium.unlimited === true) return undefined;
  const entitlement = Number(premium.entitlement);
  if (!Number.isFinite(entitlement) || entitlement <= 0) return undefined;
  const remaining = Number(premium.percent_remaining);
  if (!Number.isFinite(remaining)) return undefined;
  const left = Math.min(100, Math.max(0, remaining));
  const utilization = Math.round(10 * (100 - left)) / 1000;
  const overage = premium.overage_permitted === true;
  const reset = Date.parse(
    String(record.quota_reset_date_utc ?? record.quota_reset_date ?? ""),
  );
  return {
    status: left <= 0 && !overage ? "rejected" : "allowed",
    utilization,
    ...(Number.isFinite(reset) ? { resetsAt: Math.floor(reset / 1000) } : {}),
    overage,
  };
};

/**
 * Ask `copilot_internal/user` with `token`, read-only and bounded.
 * Undefined on any failure: a 401, a token the endpoint does not take, a
 * timeout, an answer it cannot read.
 */
export const fetchCopilotQuota = async (
  token: string,
  host?: string | null,
  fetcher: typeof fetch = fetch,
  timeoutMs = 5_000,
): Promise<CopilotQuota | undefined> => {
  try {
    const response = await fetcher(copilotUserUrl(host), {
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/json",
        "user-agent": "bay",
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return undefined;
    return parseCopilotUser(await response.json());
  } catch {
    return undefined;
  }
};

/**
 * The line Bay writes into the job's log: Lore keeps it on the job's
 * account as its `monthly` window, as it keeps a Claude job's
 * `rate_limit_event`.
 */
export const copilotQuotaLine = (quota: CopilotQuota): string =>
  `${JSON.stringify({
    jsonrpc: "2.0",
    method: COPILOT_QUOTA_METHOD,
    params: {
      agent: "copilot",
      windows: {
        monthly: {
          status: quota.status,
          utilization: quota.utilization,
          ...(quota.resetsAt !== undefined ? { resetsAt: quota.resetsAt } : {}),
          isUsingOverage: quota.overage && quota.utilization >= 1,
        },
      },
    },
  })}\n`;
