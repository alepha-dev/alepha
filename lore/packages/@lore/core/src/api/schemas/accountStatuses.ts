/**
 * What an account's last verification found (#E206): `active` it works,
 * `invalid` the provider refused it (or it expired), `inconclusive` the
 * provider could not answer (a timeout, a 429, a 5xx), which never takes a
 * working account out of service, `revoked` its owner ended it.
 */
export const ACCOUNT_STATUSES = [
  "active",
  "invalid",
  "inconclusive",
  "revoked",
] as const;

export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];
