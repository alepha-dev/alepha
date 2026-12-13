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

/**
 * The capabilities a project sets no default account for (#Q5081): nothing
 * reads one. A copy deploys through the account its Settings tab names, and
 * `alepha deploy` creating a copy picks its host or account on the Lore
 * side, never from a mark. `AccountService` refuses the mark and lists none
 * for them; the Accounts page does not offer it.
 */
export const ACCOUNT_NO_DEFAULT_CAPABILITIES: readonly string[] = ["deploy"];
