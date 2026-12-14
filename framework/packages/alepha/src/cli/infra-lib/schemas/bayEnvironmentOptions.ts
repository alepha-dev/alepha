import { type Infer, z } from "alepha";

import { bayBackupOptionsSchema } from "./bayBackupOptions.ts";
import { environmentOptionsSchema } from "./environmentOptions.ts";

/**
 * What `bay()` takes: the shared `domain`, plus the ssh destination of the
 * machine, the path of Bay's control socket on it when `bay` would not find
 * it, the stack the app is deployed into, if any, and its limits.
 */
export const bayEnvironmentOptionsSchema = environmentOptionsSchema.extend({
  /**
   * SSH destination of the Bay this environment deploys to, e.g.
   * `"deploy@bay.example.com"`. **Required**, here or through `$BAY_HOST`.
   *
   * Passed to the machine's own `ssh` binary verbatim, so it may be an
   * alias defined in `~/.ssh/config` (`"bay-prod"`). That is the point
   * of shelling out rather than speaking the protocol: `ProxyJump`,
   * `IdentityAgent`, `ControlMaster` and a per-host `User` are already
   * configured there, and stay in one place.
   *
   * There is deliberately no port, identity-file or extra-flags field
   * for the same reason. Committing this is fine: it is a hostname,
   * and the SSH key is what protects it.
   *
   * `$BAY_HOST` overrides, so CI needs no edit to a committed config.
   */
  host: z.text().optional(),
  /**
   * Absolute path to Bay's control socket on the host, when it is not the
   * one `bay` finds by itself.
   *
   * A deploy user of the system Bay needs nothing here: `bay` dials
   * `/run/bay/control.sock`, which the `bay-control` group may open. Set it
   * for a Bay run by another user in user mode, e.g.
   * `"/home/apps/.local/share/bay/control.sock"`.
   *
   * Sent as `BAY_SOCKET=<path>` in front of every `bay` command, since a
   * non-interactive ssh command reads no shell profile to export it from.
   * `$BAY_SOCKET` in the CLI's own environment overrides this value, the
   * same way `$BAY_HOST` overrides `host`.
   */
  socket: z.text().optional(),
  /**
   * The Bay stack this app is deployed into, e.g. `"crm"`.
   *
   * A stack is a `compose.yml` applied on the Bay (`bay stacks deploy`, or
   * `lore stack deploy`): the app runs as the service whose
   * `x-lore: { app: <name> }` names it, next to Postgres, Redis or anything
   * else the file declares. The environment's name is the stack
   * environment's, so `alepha deploy staging` deploys into `crm/staging`
   * and redeploys only this app's service, the Bay app `crm.<service>`.
   *
   * The stack must have been deployed first: the service is found by asking
   * the Bay, and a stack environment that does not exist yet has none. With
   * a stack, `domain` is not used: the service's routes come from the
   * stack (`x-lore.routes`, `bay stacks route`).
   *
   * Without it, the app is deployed on its own, as
   * `bay apps deploy - --name <app>`.
   *
   * `$BAY_STACK` overrides, the same way `$BAY_HOST` overrides `host`.
   */
  stack: z.text().optional(),
  /**
   * The runtime Bay runs this app on: `"node"` (the default) or `"bun"`.
   *
   * The deploy builds that one server slice (`alepha build --runtime bun`)
   * and ships it alone, and Bay runs it on its pinned Bun image instead of
   * Node. A workerd slice is never shipped: it has no entry
   * point either runtime can spawn. Ignored for a static site, which spawns
   * nothing.
   */
  runtime: z.enum(["node", "bun"]).optional(),
  /**
   * This app's own backup policy on the Bay, sent with each deploy
   * (`bay apps deploy --backup-policy`).
   *
   * Bay backs up the SQLite databases under the app's `data/` to the host's
   * bucket by itself; this sets when and how many are kept, e.g.
   * `{ enabled: true, schedule: { every: "6h" }, onDeploy: true,
   * retention: { keep: 10, daily: 7, weekly: 4 } }`. Anything left out
   * comes from the host's defaults (`bay config set apps.backup...`), and
   * an operator override (`bay apps backup --policy`, or Lore) still wins
   * over it. Refused for a static site, which has no database.
   */
  backup: bayBackupOptionsSchema.optional(),
  /**
   * The app's memory limit, e.g. `"384m"` or `"1g"`, applied with
   * `bay apps harden --memory` after every deploy, so a small host's cap
   * lives in the app's config rather than in a command someone has to
   * remember. `"default"` gives the limit back to Bay's own.
   */
  memory: z
    .text()
    .regex(/^(default|[0-9]+[kmg])$/)
    .optional(),
  /**
   * The app's process limit (64 to 32768), applied with
   * `bay apps harden --pids` after every deploy.
   */
  pids: z.integer().min(64).max(32768).optional(),
  /**
   * How many copies of the app Bay runs (1 to 32), sent as
   * `bay apps deploy --replicas`. Bay balances requests across them and
   * replaces them all at once on a deploy. Left out, the count the app runs
   * at stands. `$BAY_REPLICAS` overrides, the same way `$BAY_HOST` overrides
   * `host`.
   *
   * In a stack, a compose file that sets `x-lore.replicas` on the service
   * wins: the deploy warns when the two differ and keeps the file's count.
   * Bay refuses more than one replica for an app whose SQLite database it
   * manages; give the app Postgres first.
   */
  replicas: z.integer().min(1).max(32).optional(),
});

export type BayEnvironmentOptions = Infer<typeof bayEnvironmentOptionsSchema>;
