import { Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";

import type { ToolQuota } from "./hostChecks.ts";

/**
 * The host Claude sign-in's quota. No CLI command prints it, so it is read
 * from the usage endpoint Claude Code itself calls, with the jobs user's
 * own OAuth access token, or else from the last rate-limit event a Claude
 * job on this host's login wrote. The endpoint is undocumented: any
 * failure is unknown (no bars), never a signed-out state.
 */
export const CLAUDE_USAGE_URL = "https://api.anthropic.com/api/oauth/usage";
export const CLAUDE_OAUTH_BETA = "oauth-2025-04-20";
export const CLAUDE_KEYCHAIN_SERVICE = "Claude Code-credentials";

const GROUP = "Claude";

const WINDOW_LABELS: Record<string, string> = {
  five_hour: "5h",
  seven_day: "weekly",
};

/** `seven_day_opus` reads "weekly Opus". */
const labelOf = (window: string): string | undefined => {
  const known = WINDOW_LABELS[window];
  if (known) return known;
  const model = /^seven_day_([a-z0-9_]+)$/.exec(window)?.[1];
  if (!model || model === "oauth_apps") return undefined;
  const name = model
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
  return `weekly ${name}`;
};

/** A percent from 0 to 100; a fraction (0..1) is read as one. */
const percentOf = (value: unknown): number | undefined => {
  const n = typeof value === "string" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return undefined;
  return Math.min(100, Math.round(n * 10) / 10);
};

/** An ISO time from an ISO string, epoch seconds or epoch milliseconds. */
const timeOf = (value: unknown): string | undefined => {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return new Date(value < 1e12 ? value * 1000 : value).toISOString();
  }
  if (typeof value === "string" && value) {
    const at = Date.parse(value);
    return Number.isNaN(at) ? undefined : new Date(at).toISOString();
  }
  return undefined;
};

const ordered = (buckets: ToolQuota[]): ToolQuota[] =>
  buckets.toSorted(
    (a, b) => rank(a.label) - rank(b.label) || a.label.localeCompare(b.label),
  );
const rank = (label: string) =>
  label === "5h" ? 0 : label === "weekly" ? 1 : 2;

/**
 * The usage endpoint's answer: `five_hour`, `seven_day` and per-model
 * weekly windows, each `{ utilization, resets_at }`, as quota buckets.
 * Undefined when it holds none.
 */
export const parseClaudeUsage = (body: unknown): ToolQuota[] | undefined => {
  if (!body || typeof body !== "object") return undefined;
  const buckets: ToolQuota[] = [];
  for (const [window, value] of Object.entries(body as Record<string, any>)) {
    if (!value || typeof value !== "object") continue;
    const label = labelOf(window);
    const usedPercent = percentOf(value.utilization);
    if (!label || usedPercent === undefined) continue;
    const resetsAt = timeOf(value.resets_at ?? value.resetsAt);
    buckets.push({
      label,
      group: GROUP,
      usedPercent,
      ...(resetsAt ? { resetsAt } : {}),
    });
  }
  return buckets.length ? ordered(buckets) : undefined;
};

/**
 * A `rate_limit_event` line from Claude Code's stream-json: its
 * `unifiedWindows` (an object keyed by window, or a list of windows with a
 * `window` or `type` name) as quota buckets. Undefined for any other line.
 */
export const parseRateLimitEvent = (line: string): ToolQuota[] | undefined => {
  if (!line.includes("rate_limit_event")) return undefined;
  let event: Record<string, any>;
  try {
    event = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (event?.type !== "rate_limit_event") return undefined;
  const windows =
    event.unifiedWindows ??
    event.rate_limit_info?.unifiedWindows ??
    event.rateLimitInfo?.unifiedWindows;
  if (!windows || typeof windows !== "object") return undefined;
  const entries: Array<[string, any]> = Array.isArray(windows)
    ? windows.map((w) => [String(w?.window ?? w?.type ?? w?.name ?? ""), w])
    : Object.entries(windows);
  const buckets: ToolQuota[] = [];
  for (const [window, value] of entries) {
    if (!value || typeof value !== "object") continue;
    const label = labelOf(
      window.replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase(),
    );
    const usedPercent = percentOf(value.utilization);
    if (!label || usedPercent === undefined) continue;
    const resetsAt = timeOf(value.resetsAt ?? value.resets_at);
    buckets.push({
      label,
      group: GROUP,
      usedPercent,
      ...(resetsAt ? { resetsAt } : {}),
    });
  }
  return buckets.length ? ordered(buckets) : undefined;
};

/**
 * The access token in Claude Code's stored credentials
 * (`{ claudeAiOauth: { accessToken, expiresAt } }`), unless it has expired:
 * the probe never refreshes it, which would race the CLI's own refresh.
 */
export const claudeAccessToken = (
  stored: string,
  now = Alepha.create().inject(DateTimeProvider).nowMillis(),
): string | undefined => {
  let parsed: Record<string, any>;
  try {
    parsed = JSON.parse(stored.trim());
  } catch {
    return undefined;
  }
  const oauth = parsed?.claudeAiOauth;
  const token = oauth?.accessToken;
  if (typeof token !== "string" || !token) return undefined;
  const expires = Number(oauth.expiresAt);
  if (Number.isFinite(expires) && expires > 0 && expires <= now)
    return undefined;
  return token;
};

/**
 * Ask the usage endpoint with `token`, read-only and bounded. Undefined
 * on any failure: a 401, a timeout, an answer it cannot read.
 */
export const fetchClaudeUsage = async (
  token: string,
  fetcher: typeof fetch = fetch,
  timeoutMs = 5_000,
): Promise<ToolQuota[] | undefined> => {
  try {
    const response = await fetcher(CLAUDE_USAGE_URL, {
      headers: {
        authorization: `Bearer ${token}`,
        "anthropic-beta": CLAUDE_OAUTH_BETA,
        accept: "application/json",
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return undefined;
    return parseClaudeUsage(await response.json());
  } catch {
    return undefined;
  }
};
