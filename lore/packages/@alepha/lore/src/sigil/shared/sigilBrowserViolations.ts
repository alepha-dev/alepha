import type { SigilViolation } from "./schemas/sigilViolation.ts";

/**
 * Runtime rule names accepted from client/browser reports (`origin: "client"`).
 *
 * Enforced in BOTH `SigilProxyController` (`@alepha/lore/sigil`) and
 * `SigilIngestService` (`@lore/ship`). Any server rule (`db.*`, `request.*`,
 * `http.*`, `loop.*`, `process.*`, `security.*`, `cf.*`, `cache.*`, `job.*`)
 * arriving with `origin: "client"` is dropped.
 */
export const SIGIL_BROWSER_VIOLATION_RULES = [
  "ui.repeated-action",
  "ui.slow-interaction",
  "ui.layout-shift",
  "ui.hydration-mismatch",
] as const;

export type SigilBrowserViolationRule =
  (typeof SIGIL_BROWSER_VIOLATION_RULES)[number];

/**
 * Units accepted on browser runtime violations.
 */
export const SIGIL_BROWSER_VIOLATION_UNITS = [
  "calls",
  "ms",
  "score",
  "count",
] as const;

const ALLOWED_RULES = new Set<string>(SIGIL_BROWSER_VIOLATION_RULES);
const ALLOWED_UNITS = new Set<string>(SIGIL_BROWSER_VIOLATION_UNITS);

/**
 * Upper bound on client-reported numeric measures/limits to reject spoofed
 * extreme or non-finite values.
 */
const MAX_CLIENT_VIOLATION_VALUE = 1_000_000;

/**
 * Whether `rule` is on the browser runtime violation allowlist.
 */
export const isSigilBrowserViolationRule = (
  rule: string,
): rule is SigilBrowserViolationRule => ALLOWED_RULES.has(rule);

/**
 * Strictly validate and normalize a client-origin violation payload.
 * Returns `undefined` if the rule is not allowlisted, values are out of
 * bounds / non-finite / negative, or the unit is not allowed.
 */
export const sanitizeClientViolation = (
  value: unknown,
): SigilViolation | undefined => {
  if (!value || typeof value !== "object") {
    return undefined;
  }
  const v = value as Record<string, unknown>;
  if (typeof v.rule !== "string" || !ALLOWED_RULES.has(v.rule)) {
    return undefined;
  }
  if (
    typeof v.measured !== "number" ||
    !Number.isFinite(v.measured) ||
    v.measured < 0 ||
    v.measured > MAX_CLIENT_VIOLATION_VALUE
  ) {
    return undefined;
  }
  if (
    typeof v.limit !== "number" ||
    !Number.isFinite(v.limit) ||
    v.limit < 0 ||
    v.limit > MAX_CLIENT_VIOLATION_VALUE
  ) {
    return undefined;
  }
  if (typeof v.unit !== "string" || !ALLOWED_UNITS.has(v.unit)) {
    return undefined;
  }
  if (typeof v.coldStart !== "boolean") {
    return undefined;
  }
  return {
    rule: v.rule,
    measured: v.measured,
    limit: v.limit,
    unit: v.unit,
    coldStart: v.coldStart,
  };
};
