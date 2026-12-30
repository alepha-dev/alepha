import { type Infer, z } from "alepha";
import { users } from "alepha/api/users";
import { $entity, db } from "alepha/orm";

import { upgradeChannelSchema } from "../../machine/schemas/machineConfigSchema.ts";
import { projects } from "./projects.ts";

/**
 * A computer running the TypeScript Bay (`@alepha/bay`), linked to Lore.
 *
 * A machine enrols with a one-time token,
 * holds one outbound WebSocket on `/ws/machines`, and calls the machine API
 * (`/api/machines/*`) with its own bearer.
 *
 * Its home project is `projectId`, and `machine_projects` lends it to
 * others. New columns are optional with no `db.default`, so each lands as a
 * plain `ALTER TABLE ADD COLUMN` (see "Migration safety on SQLite" in
 * `apps/lore/AGENTS.md`).
 */
export const machines = $entity({
  name: "machines",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
    /**
     * The home project. Restrict: a project holding machines is not deleted
     * from under them.
     */
    projectId: db.ref(z.integer(), () => projects.cols.id, {
      onDelete: "restrict",
    }),
    createdBy: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "set null",
    }),
    slug: z.string().min(1).max(64),
    label: z.string().max(100).optional(),
    /** Hash of the machine's bearer; the bearer itself is never stored. */
    secretHash: z.string().max(256).optional(),
    /** The bearer's first characters, so a member can tell two apart. */
    secretPrefix: z.string().max(32).optional(),
    /** Hash of the one-time enrolment token, cleared once traded. */
    enrolmentHash: z.string().max(256).optional(),
    enrolmentExpiresAt: z.string().optional(),
    connectedAt: z.string().optional(),
    disconnectedAt: z.string().optional(),
    /** The link that holds the machine now; a stale disconnect is ignored. */
    connectionId: z.string().max(64).optional(),
    lastSeenAt: z.string().optional(),
    publicIp: z.string().max(45).optional(),
    /** What `hello` said. */
    version: z.string().max(32).optional(),
    platform: z.string().max(32).optional(),
    arch: z.string().max(32).optional(),
    modules: z.array(z.string().max(32)).max(16).optional(),
    /**
     * The configuration Lore holds for the machine, without its secrets,
     * which are sealed in `configSecrets` under `lore:machines:v1`.
     */
    config: z.record(z.string(), z.any()).optional(),
    configSecrets: z.string().max(8192).optional(),
    configRevision: z.integer().min(0).optional(),
    /** The revision the machine last applied, from `config-ack`. */
    configAckRevision: z.integer().min(0).optional(),
    configError: z.string().max(2000).optional(),
    offlineSince: z.string().optional(),
    expiresAt: z.string().optional(),
    /**
     * When `machine.expired` was raised for the current `expiresAt`: the
     * once-per-occurrence claim. Cleared when the time to live moves.
     */
    notifiedExpiredAt: z.string().optional(),
    /** Disk use, in percent, at which `machine.resource_high` is raised. */
    alertDiskPercent: z.integer().min(1).max(100).optional(),
    /** Memory use, in percent, at which `machine.resource_high` is raised. */
    alertMemoryPercent: z.integer().min(1).max(100).optional(),
    /** The resources over their threshold now, with since when. */
    resourceAlerts: z.record(z.string(), z.string()).optional(),
    /**
     * The machine's current reading (#Q5310): the gauges of its last `stats`
     * frame, upserted on every frame. A point value, never read back from
     * the `machine_gauges` series, whose measures are sums.
     */
    gauges: z.record(z.string(), z.number()).optional(),
    /** When the machine took that reading, on its own clock. */
    gaugesAt: z.string().max(40).optional(),
    /**
     * Deferred Bay upgrade target version (`x.y.z`, #Q5687): held while
     * write-lane jobs finish, preventing new dispatches until the upgrade
     * command is sent once running write jobs reach 0.
     */
    pendingUpgradeVersion: z.string().max(32).optional(),
    /**
     * User who asked for the deferred upgrade (#Q5687).
     */
    pendingUpgradeBy: z.string().max(64).optional(),
    /**
     * When the deferred upgrade was recorded (#Q5687).
     */
    pendingUpgradeAt: z.string().max(40).optional(),
    /**
     * The deferred upgrade is Lore's own (#Q6580): it waits for every running
     * job, not the write ones only, and goes with `upgradeAuto`.
     */
    pendingUpgradeAuto: z.boolean().optional(),
    /**
     * Whether the machine's Bay upgrades itself, and on which channel, as its
     * last inventory said (#Q6580). Unset for a Bay older than 1.9.0, which is
     * left to the button.
     */
    upgradeAuto: z.boolean().optional(),
    upgradeChannel: upgradeChannelSchema.optional(),
    /**
     * Since when the machine is behind its channel, whichever version that
     * was then: its queue is held once this is a day old.
     */
    upgradeBehindSince: z.string().max(40).optional(),
    /** The version never sent again by itself, and why: a newer one is. */
    upgradeSkipped: z
      .object({
        version: z.string().max(32),
        reason: z.enum(["handoff", "restart", "install", "rolled-back"]),
        at: z.string().max(40),
      })
      .optional(),
    /** How many times in a row a version did not install. */
    upgradeInstallFailures: z
      .object({ version: z.string().max(32), count: z.integer() })
      .optional(),
  }),
  indexes: [
    { columns: ["projectId", "slug"], unique: true },
    { columns: ["secretHash"], unique: true },
    { columns: ["enrolmentHash"], unique: true },
  ],
});

export type Machine = Infer<typeof machines.schema>;
