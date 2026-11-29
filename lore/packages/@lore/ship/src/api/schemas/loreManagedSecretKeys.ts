/**
 * The variables Lore writes into a copy's secret set itself, each with the
 * control on the copy's page that owns it (#Q4596).
 *
 * ## ⚠️ Not `EXCLUDED_SECRET_KEYS`
 *
 * That set is the deploy chain's "never pushed as a runtime secret" list,
 * shared with the Cloudflare and Bay adapters, and `AppSecretService.set`
 * refuses every name in it. These names are the opposite: rows of the set
 * like any other, opened by the deploy and carried to the copy on both hosts,
 * written only through `AppSecretService.setManaged`. A person cannot set one
 * on the Environment tab, the CLI or MCP: the refusal names the control that
 * writes it.
 *
 * Browser-safe, so the Environment tab flags them before it sends.
 */
export const LORE_MANAGED_SECRET_KEYS: ReadonlyMap<string, string> = new Map([
  ["LORE_PERSONA_KEY", "Persona sign-in"],
  ["LORE_PERSONA_MODE", "Persona sign-in"],
  ["LORE_PERSONAS", "Persona sign-in"],
  ["SITE_GATE_USERNAME", "Protect the app"],
  ["SITE_GATE_PASSWORD", "Protect the app"],
]);
