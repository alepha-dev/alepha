/**
 * The runtimes a deploy target of this kind can run, in preference order:
 * a `bay` (a machine) runs a Node or Bun process (Node preferred when a tag
 * carries both), a `cloudflare` account runs a Worker. Nothing an owner can
 * set changes either; it is what epic #1's runtime gate (#1598) refuses an
 * artifact against.
 *
 * A module rather than a method, for the reason `defaultAppInstance` is: its
 * callers are the server and the Deploy tab, which is a browser and cannot
 * inject a service.
 */
export const acceptedRuntimes = (type: "bay" | "cloudflare"): string[] =>
  type === "bay" ? ["node", "bun"] : ["workerd"];
