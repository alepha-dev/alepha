import { type Infer, z } from "alepha";
import { users } from "alepha/api/users";
import { $entity, db } from "alepha/orm";

import {
  HOST_FRONT_DOORS,
  HOST_PUBLIC_LISTENERS,
} from "../schemas/hostFrontDoorSchemas.ts";
import { hostJobToolSchema } from "../schemas/hostInventoryJobsSchema.ts";
import { projects } from "./projects.ts";

/**
 * The kinds of deploy destination a host can be.
 *
 * `bay`: a VPS running `bay serve`, which dials Lore over a websocket with a
 * secret Lore minted. `cloudflare`: an account reached over the REST API with
 * a token its owner pasted (epic #22). The discriminator exists now so the
 * second arrives without a data migration.
 */
export const HOST_TYPES = ["bay", "cloudflare"] as const;

export type HostType = (typeof HOST_TYPES)[number];

/**
 * An **host** is a deploy destination that belongs to a project, its home,
 * and is lent to the projects that may deploy onto it (epic #E126).
 *
 * ## This concept changed meaning three times and spelling once
 *
 * The migration history holds `outposts`, `outpost_apps` and `outpost_events`,
 * created on 2026-08-02 and dropped on 2026-08-06 (folios #64 and #65). Those
 * were an agent on a VPS that Lore controlled over an INBOUND API, and folio
 * #64 killed that design because a control channel to a VPS is
 * root-equivalent. Do not read those migrations as this table's past: they
 * describe a different, deleted thing, and they are correct as they stand.
 *
 * What replaced it (folio #1152, then #1184) inverts the direction: the
 * machine dials OUT to Lore and holds a websocket open, and the capability
 * ceiling is the closed action vocabulary (`restart`, `deploy`), not the
 * channel. Folio #1154 then made outposts Lore-scope and admin-only, and
 * folio #1194 reversed that on 2026-09-04 and renamed them hosts, owned by
 * a user. Epic #E126 (folio #F1468) moved them from the user to a project on
 * 2026-11-11: who acts on a host is a matter of rank in its home project.
 *
 * Folio #64 warned that `SigilIngestController` and its sibling were "one
 * grep apart and will be confused otherwise". The same holds here: a sigil
 * is an app's telemetry credential, a host is a machine's deploy
 * credential, and neither is the other.
 *
 * ## Home and loan are two facts
 *
 * `projectId` is the home: the project whose members manage the host, each
 * by their rank. The lending join (`host_projects`, #1837) is which projects
 * may deploy through it. The home usually holds a loan too, and need not. A
 * deploy never names the host on the wire: it resolves server-side from an
 * app instance, which resolves from a project (folio #96's `targetId`
 * warning).
 *
 * Every host has a home since #Q3627: `projectId` is required. Production
 * held none without one on 2026-11-14, so the migration that made it
 * required refuses to run while any host has none rather than delete it. On
 * SQLite / D1 the column itself stays nullable, since tightening it is a
 * rebuild of a table with nine children (see below): a trigger refuses a
 * NULL instead. Postgres carries `NOT NULL`.
 *
 * ## `ownerUserId` is an anchor, not an owner
 *
 * It cannot go: it is a NOT NULL cascade foreign key, and dropping or
 * relaxing it is a table rebuild, refused on a table with nine children
 * (`migration-safety.spec.ts`). So it stays as the user whose deletion would
 * cascade to the row, and it is never read for access. A homed host's
 * anchor is its home project's owner, who cannot delete their account while
 * they own a live project; `HostAnchorHooks` repoints it on an ownership
 * transfer and before a user is deleted.
 *
 * ## The rows that reference this table
 *
 * `app_instances.hostId` (#1767) is `.optional()` INSIDE
 * `db.ref(...)` with `onDelete: "set null"`: a host that goes, with its
 * anchor's account or by a delete, must not be blockable by the projects that
 * borrowed it, and must not delete their deploy targets.
 *
 * `deployments` (epic #1, #1201) carries a denormalised `(hostSlug,
 * hostType)` snapshot beside a soft `hostId`, so history outlives the row.
 */
export const hosts = $entity({
  name: "hosts",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
    /**
     * The cascade anchor, never read for access: see the entity's doc.
     */
    ownerUserId: db.ref(z.uuid(), () => users.cols.id, {
      onDelete: "cascade",
    }),
    /**
     * The home project, whose members manage the host by their rank.
     * Required since #Q3627. `restrict`, and never reached in practice:
     * projects are soft-deleted, and a guard refuses to delete a project
     * that is the home of a host.
     */
    projectId: db.ref(z.integer(), () => projects.cols.id, {
      onDelete: "restrict",
    }),
    /**
     * Who added or provisioned the host, for display only: a provisioned
     * server lives in that person's cloud account.
     */
    createdBy: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "set null",
    }),
    type: z.enum(HOST_TYPES).meta({ mode: "text" }),
    /**
     * The identifier a person types and `bay connector show` prints. Unique
     * per home project; two projects may both have `ovh-1`. Renamed through
     * `HostService.rename` (#Q4677): the machine keys on its secret, not on
     * this.
     */
    slug: z.string().min(1).max(64),
    /**
     * Free text shown beside the slug.
     */
    label: z.string().max(100).optional(),
    /**
     * `bay` only, and null on every `cloudflare` row. The secret Lore
     * minted, stored as a hash for the reason a password is: a database that
     * leaks must not be a fleet that leaks. Nothing ever returns it;
     * rotation is the only way to a new one.
     *
     * A cloudflare host has nothing to put here: its credential is one its
     * owner pasted, it has to be replayed against Cloudflare, and so it is
     * sealed in {@link credential} rather than hashed. The unique index
     * tolerates that because SQLite and Postgres both treat NULLs as
     * distinct in a unique index, so any number of cloudflare rows coexist
     * while two `bay` rows still cannot share a secret.
     */
    secretHash: z.string().max(256).optional(),
    /**
     * The first characters of whichever credential the type holds, so the UI
     * can name a credential it can never rebuild: the minted secret for
     * `bay`, the pasted token for `cloudflare` (#1629). Both are the kind's
     * marker plus eight characters.
     */
    secretPrefix: z.string().max(32).optional(),
    /**
     * `cloudflare` only. The API token its owner pasted, sealed by
     * `CredentialSealService` under `lore:estates:v1` (#1631).
     *
     * `z.string().max(1024)` and never `z.text()`: `z.text()` caps at 255,
     * and a sealed 60-character token is already about 200 hex characters,
     * so the shorter column would refuse the write. Never written by a
     * client: the only writer is the create-and-check path.
     */
    credential: z.string().max(1024).optional(),
    /**
     * Which key derivation sealed {@link credential}, so re-sealing after an
     * `APP_SECRET` rotation is a script rather than a crisis. See
     * `CredentialSealService.KEY_VERSION`.
     */
    credentialKeyVersion: z.integer().optional(),
    /**
     * `cloudflare` only. The Cloudflare account the token is checked
     * against, so no probe has to guess one and none ever reads Lore's own
     * `CLOUDFLARE_ACCOUNT_ID`.
     *
     * Loose here and strict on the way in (32 hex characters, #1629), for
     * the reason `hostSlugSchema` gives: a constraint tightened on a
     * column makes a pre-existing row fail to decode, and a row that fails
     * its schema throws every query that touches the table.
     */
    accountId: z.string().max(64).optional(),
    /**
     * When the token was last proven against Cloudflare, ISO, server-written
     * (#1630). Never null on a cloudflare row: the checks run before the row
     * is written, so a host that exists has passed at least once.
     */
    credentialCheckedAt: z.string().optional(),
    /**
     * Why the last check failed, naming the permission group in Cloudflare's
     * own words; null when it passed (#1630). Server-written. It is what the
     * derived `credentialStatus` reads, together with
     * {@link credentialExpiresAt}.
     */
    credentialError: z.string().max(1024).optional(),
    /**
     * When Cloudflare says the token expires, ISO, from the verify endpoint
     * (#1630). Applied at READ time, so a token that expires at noon reads
     * invalid at noon rather than at the next midnight sweep.
     */
    credentialExpiresAt: z.string().optional(),
    /**
     * Whether CPU and memory pushes are also written to the `$analytics`
     * series. Gates the series only: the live gauge on this row is always
     * kept, because the host list reads it (#1627).
     */
    collectSeries: db.default(z.boolean(), false),
    /**
     * Whether a `deploy` command may be enqueued for this host. Off by
     * default, so a freshly enrolled machine is stats-only until its owner
     * says otherwise: #1626 refuses at enqueue, and the connector refuses
     * too, from the `welcome` frame.
     */
    deployAllowed: db.default(z.boolean(), false),
    /**
     * Whether one-shot jobs (#Q3983, #Q3984) may run on this host: agent
     * jobs now, CI later. Off by default, like deploys, and separate from
     * them: a job runs code of a repository on the machine. Bay refuses a
     * `job-run` without it, from the `welcome` frame.
     */
    jobsAllowed: db.default(z.boolean(), false),
    /**
     * An **Agent host** (#Q3985): this host runs agent CLI jobs. Since
     * #E187 a job signs its agent in with the project's agent account,
     * sent in its spec; the host's status comes from the agent CLIs its
     * inventory reports (`agentStatusOf`), with no check job. Requires
     * `jobsAllowed`. Lent like everything else on a host.
     */
    agentHost: db.default(z.boolean(), false),
    /**
     * What the machine's jobs user has (#Q4220), from its inventory: each
     * agent CLI, git, gh and lore, found or not, with a version or an error.
     * The Agent role card lists it; an agent job naming an agent it does
     * not report is refused before it is queued.
     */
    jobsTools: z.array(hostJobToolSchema).optional(),
    /**
     * Whether the machine's Bay prepares a job's source (#E173), from its
     * inventory: a read or write job is refused on a host that does not,
     * with "upgrade Bay", never sent to be refused there.
     */
    jobsSources: z.boolean().optional(),
    /**
     * Whether the machine's Bay returns an agent job's final reply in its
     * terminal ack (#Q4288), from its inventory. Without it a job ends with
     * no reply, and its page says to upgrade Bay on that host.
     */
    jobsResult: z.boolean().optional(),
    /**
     * Whether the machine's Bay runs a job with the GitHub token its spec
     * carries (#Q4365), from its inventory: a job of a connected project
     * gets one only on such a host.
     */
    jobsGitHubTokens: z.boolean().optional(),
    /**
     * Whether the machine's Bay claims a job in the lane its spec names
     * (#Q4586), from its inventory: the spec carries `lane` only then.
     */
    jobsLanes: z.boolean().optional(),
    /**
     * Whether the machine's Bay signs a job's agent CLI in with the agent
     * account its spec carries (#Q4639, #Q4636), from its inventory: the
     * spec carries `agentAccount` only then, and a job with no account is
     * refused only there.
     */
    jobsAgentAccounts: z.boolean().optional(),
    /**
     * Whether the machine's Bay prepares a job's source from any git remote
     * with its jobs user's own credentials (#Q4644), from its inventory: a
     * job of a project whose repository is not on GitHub runs only there.
     */
    jobsGitRemotes: z.boolean().optional(),
    /**
     * Whether the machine's Bay pokes, then kills, an agent job silent for
     * its idle window, and reads that window from the spec (#Q4718), from
     * its inventory: Lore sends `idleSeconds` only there.
     */
    jobsIdleGuard: z.boolean().optional(),
    /**
     * The Unix user its jobs run as, from its inventory (#Q4254): empty when
     * the machine reported and named none (no `bay config jobs --user`),
     * absent when it never reported. The Tools section tells those apart.
     */
    jobsUser: z.string().max(64).optional(),
    /**
     * How many jobs the machine runs at once (`--max-jobs`, #Q4249), and how
     * many it said it runs in its last inventory: the dispatcher hands it up
     * to `jobsMaxJobs` queued jobs, and the Agent card shows both.
     */
    jobsMaxJobs: z.integer().optional(),
    jobsRunning: z.integer().optional(),
    /**
     * How many jobs that change no code the machine runs beside those
     * (`--max-read-jobs`, #Q4525): the read lane's width. Absent on a host
     * whose Bay has one limit for every job, which then keeps one lane.
     */
    jobsMaxReadJobs: z.integer().optional(),
    /**
     * How many persistent chat sessions the machine runs beside read and write
     * jobs (`--max-chat-jobs`, #Q4892): the chat lane's width. Absent on an
     * older Bay that has no chat lane.
     */
    jobsMaxChatJobs: z.integer().optional(),
    /**
     * How often the connector pushes its gauge, in seconds. Reaches the
     * machine in the `welcome` frame (#1782). A UX choice, not a cost one.
     */
    statsIntervalSeconds: db.default(z.integer().min(60).max(86_400), 1800),
    /**
     * The systemd units the machine reports (#Q4422), sent on the `welcome`
     * and `config` frames: Bay reads their state and reports every change,
     * read only. Absent watches none. Normalised by `HostUnitEvents`.
     */
    watchUnits: z.array(z.string().max(200)).max(20).optional(),
    /**
     * Disk and memory thresholds, in percent (#Q4423): a reading at or above
     * one raises `host.resource_high`. Absent is off.
     */
    alertDiskPercent: z.integer().min(1).max(100).optional(),
    alertMemoryPercent: z.integer().min(1).max(100).optional(),
    /**
     * The alerts raised and not yet cleared, by resource, with when each was
     * raised: the edge `HostResourceAlerts` keeps so an alert fires once.
     */
    resourceAlerts: z
      .object({ disk: z.string().optional(), memory: z.string().optional() })
      .optional(),
    /**
     * `bay` only: how the host's HTTP apps reach the world (#E200, #Q4859).
     * `none` is Bay on 80 and 443 with its own certificates; `cloudflare` is
     * a Cloudflare Tunnel Lore created and the machine runs. Changed by
     * someone holding `machine:update`, through `HostFrontDoorService`.
     */
    frontDoor: db.default(z.enum(HOST_FRONT_DOORS), "none"),
    /**
     * The `cloudflare` host whose API token the front door uses: its
     * account holds the tunnel, and its token writes the ingress and the DNS.
     * The machine never receives that token. A plain id and not a foreign
     * key: a reference from this table to itself would make the column a
     * rebuild on SQLite, refused on a table with nine children. Deleting
     * the Cloudflare host is refused while a front door uses it
     * (`HostFrontDoorService`).
     */
    frontDoorHostId: z.uuid().optional(),
    /**
     * The tunnel's id at Cloudflare, absent until the front door is on.
     */
    tunnelId: z.string().max(64).optional(),
    /**
     * The tunnel token the machine's `cloudflared` replicas run with, sealed
     * like a Cloudflare host's credential (`CredentialSealService`). Sent in
     * its own frame after every `welcome`, never in one. `z.string().max()`
     * and not `z.text()`, for the reason {@link credential} gives.
     */
    tunnelToken: z.string().max(2048).optional(),
    tunnelTokenKeyVersion: z.integer().optional(),
    /**
     * When the machine last acknowledged holding the tunnel token.
     */
    tunnelTokenAckAt: z.string().optional(),
    /**
     * A rotation's old connectors (#Q4859): Cloudflare keeps a connected
     * replica on the old secret, so their ids are kept here and deleted
     * once the machine acknowledges the new token, which it does after its
     * replicas restarted on it.
     */
    tunnelStaleConnectors: z.array(z.string().max(64)).max(16).optional(),
    /**
     * Whether the host still serves 80 and 443 beside its tunnel (#Q4874):
     * `open` until every domain is adopted or the owner closes them.
     */
    publicListeners: db.default(z.enum(HOST_PUBLIC_LISTENERS), "open"),
    /**
     * The domains the front door adopted (#Q4873): their DNS is the
     * tunnel's, Cloudflare terminates their TLS, and Bay holds no
     * certificate for them (#Q4874). Kept with the DNS records Lore owns,
     * on the row so every welcome can say them.
     */
    frontDoorDomains: z.array(z.string().max(253)).max(200).optional(),
    /**
     * The last thing that went wrong with the front door, in Cloudflare's or
     * the machine's words: a refused token, a failed API call. Cleared by the
     * next success. Never a secret.
     */
    frontDoorError: z.string().max(1024).optional(),
    /**
     * Liveness, as two stamps. The HTTP list runs in the Worker and cannot
     * see sockets that live in a Durable Object, so the endpoint stamps the
     * row instead (#1782). `online` is `connectedAt > disconnectedAt` and
     * `lastSeenAt` within twice the interval; the second clause guards a
     * lost close event. See `HostService.isOnline`.
     */
    connectedAt: z.string().optional(),
    disconnectedAt: z.string().optional(),
    /**
     * The socket that last connected. A close event names its socket, and
     * one for an OLDER socket can arrive after a reconnect; without this the
     * new connection would be marked offline by the old one's goodbye.
     */
    connectionId: z.string().max(64).optional(),
    /**
     * Last frame received, on connect or on a stats push.
     */
    lastSeenAt: z.string().optional(),
    /**
     * The address the machine connected FROM, as Lore saw it at the
     * handshake (`cf-connecting-ip` on Cloudflare, else the first
     * `x-forwarded-for` hop) (#Q3137). What a test hostname derives from, so
     * a server bought for an hour can serve HTTPS with no DNS to set up. Seen
     * by Lore rather than reported by the machine, which behind a 1:1 NAT
     * knows only its private address. Absent for a machine that never
     * connected, or behind nothing Lore can read.
     */
    publicIp: z.string().max(45).optional(),
    /**
     * When a throwaway host was meant to be gone (#Q3138), set from a TTL
     * (`lore host add --ttl 2h`). Past it the host reads `overdue` and
     * its owner is told once; Lore deletes nothing and stops nothing.
     */
    expiresAt: z.string().optional(),
    /**
     * When the owner was told the host is overdue: the one notification's
     * claim, set by the same UPDATE that selects it, cleared when the TTL
     * moves.
     */
    notifiedOverdueAt: z.string().optional(),
    /**
     * When the outage that `host.offline` reported began (#Q3733): the one
     * event's claim, set by the same UPDATE that records it, and cleared by
     * the one that records `host.online` once the machine is back. Null
     * while the host is up, or down for less than the grace period.
     */
    offlineSince: z.string().optional(),
    /**
     * The hash of a one-time enrolment secret (`enr_`, #Q3165), the one a
     * provisioned server's cloud-init carries. User data is readable through
     * the metadata service, so what sits there must be worthless once used:
     * `bay connector set` exchanges it for the long-lived secret over
     * `POST /estates/enrol`, and the first handshake made with that secret
     * clears this column. Never accepted by the handshake itself.
     */
    enrolmentHash: z.string().max(256).optional(),
    /**
     * When the enrolment secret stops being accepted, ISO.
     */
    enrolmentExpiresAt: z.string().optional(),
    /**
     * The provider a `lore host provision` bought the server from
     * (`scaleway`, #Q3166), absent for a machine enrolled by hand. Lore
     * holds no key for it: the CLI terminates the server through the
     * provider's own CLI, so these columns are what it needs to name the
     * server, and what the host page shows (#Q3168).
     */
    provider: z.string().max(32).optional(),
    providerServerId: z.string().max(128).optional(),
    providerServerType: z.string().max(64).optional(),
    providerZone: z.string().max(64).optional(),
    /**
     * The server type's hourly price in euros, read from the provider's
     * catalogue once at provision and stored, never refetched.
     */
    hourlyPrice: z.number().min(0).optional(),
    provisionedAt: z.string().optional(),
    /**
     * The live gauge, upserted on every stats push. A point value, never a
     * series: "CPU is 34% right now" is this row, "CPU over 30 days" is
     * `$analytics` (#1627).
     */
    cpuPercent: z.number().min(0).max(100).optional(),
    memoryPercent: z.number().min(0).max(100).optional(),
    statsAt: z.string().optional(),
  }),
  indexes: [
    { columns: ["projectId", "slug"], unique: true },
    // The handshake resolves a secret by its hash and by nothing else.
    { columns: ["secretHash"], unique: true },
    // The enrolment exchange resolves its secret the same way.
    { columns: ["enrolmentHash"], unique: true },
  ],
});

export type Host = Infer<typeof hosts.schema>;
export type HostInsert = Infer<typeof hosts.insertSchema>;
