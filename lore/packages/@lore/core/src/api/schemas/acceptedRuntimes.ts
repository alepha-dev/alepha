import type { HostType } from "../entities/hosts.ts";

/**
 * The runtimes a host of this type can run, in preference order.
 *
 * A property of the TYPE, not of the row: a `bay` runs a Node or Bun process
 * (Node preferred by default when a tag carries both), a `cloudflare` account
 * runs a Worker, and nothing an owner can set changes either. It is what epic
 * #1's runtime gate (#1598) refuses an artifact against.
 *
 * ## ⚠️ A module rather than a method, for the reason `defaultAppInstance` is
 *
 * Its two callers are `HostService`, which is the server, and the Deploy tab,
 * which is a browser and cannot inject a service. A second copy of the mapping
 * in the web layer is how the button comes to offer a deploy the server then
 * refuses - and the refusal would arrive after the operator has already
 * clicked, which is the exact experience objective 6 of #1203 exists to
 * prevent.
 */
export const acceptedRuntimes = (type: HostType): string[] =>
  type === "bay" ? ["node", "bun"] : ["workerd"];
