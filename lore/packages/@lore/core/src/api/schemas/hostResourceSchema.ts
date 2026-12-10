import { type Infer, z } from "alepha";

import { hosts } from "../entities/hosts.ts";
import {
  HOST_FRONT_DOORS,
  HOST_PUBLIC_LISTENERS,
} from "./hostFrontDoorSchemas.ts";

/**
 * A host as a member of its home project sees it.
 *
 * ⚠️ **A `pick` allowlist, never an `omit`.** It used to be the entity minus
 * `secretHash`, which meant the class doc's promise ("no future field added
 * to the row reaches a browser by accident") was true only until somebody
 * added a secret column: #1631's `credential` would have crossed by default,
 * sealed but present. Subtractive is the wrong direction for a read path.
 * Adding a column to `hosts` now shows nothing until a line is added here,
 * which is a decision somebody makes rather than one that makes itself.
 *
 * What crosses for a cloudflare host: `accountId`, `secretPrefix` (the
 * mask, the same column bay uses) and the check fields (#1630). What never
 * crosses: `credential` and `credentialKeyVersion`, for the owner included.
 * One read path that returns plaintext is one a later permission bug can
 * widen.
 *
 * Plus two facts derived at read time: `online`, from the liveness stamps
 * (see `HostService.isOnline`), and `acceptedRuntimes`, from the type,
 * which is what epic #1's runtime gate (#1598) reads.
 *
 * Lives here rather than beside the controller because the browser reads it
 * too, and importing it from `HostController.ts` would pull the repository
 * and the database provider into the client bundle.
 */
export const hostResourceSchema = hosts.schema
  .pick({
    id: true,
    createdAt: true,
    updatedAt: true,
    type: true,
    slug: true,
    label: true,
    // The mask, for both types: enough to name a credential, never enough to
    // rebuild one.
    secretPrefix: true,
    // Cloudflare: the account the token was checked against, and what #1630
    // stored about that check.
    accountId: true,
    credentialCheckedAt: true,
    credentialError: true,
    credentialExpiresAt: true,
    collectSeries: true,
    deployAllowed: true,
    jobsAllowed: true,
    agentHost: true,
    jobsTools: true,
    jobsSources: true,
    jobsGitHubTokens: true,
    jobsAgentAccounts: true,
    jobsGitRemotes: true,
    jobsResult: true,
    jobsUser: true,
    jobsMaxJobs: true,
    jobsMaxReadJobs: true,
    jobsMaxChatJobs: true,
    jobsRunning: true,
    statsIntervalSeconds: true,
    watchUnits: true,
    alertDiskPercent: true,
    alertMemoryPercent: true,
    // The front door (#E200): never `tunnelToken`, which is the machine's.
    // `frontDoor` and `publicListeners` are below, optional.
    frontDoorHostId: true,
    tunnelId: true,
    tunnelTokenAckAt: true,
    frontDoorDomains: true,
    frontDoorError: true,
    connectedAt: true,
    disconnectedAt: true,
    connectionId: true,
    lastSeenAt: true,
    publicIp: true,
    expiresAt: true,
    // A server `lore host provision` bought (#Q3166).
    provider: true,
    providerServerId: true,
    providerServerType: true,
    providerZone: true,
    hourlyPrice: true,
    provisionedAt: true,
    cpuPercent: true,
    memoryPercent: true,
    statsAt: true,
  })
  .extend({
    /**
     * An Agent host's status, derived from its inventory's agent CLIs
     * (#Q4636, `agentHostStatusOf`): no check job writes it any more.
     */
    agentStatus: z.enum(["checking", "available", "unavailable"]).optional(),
    /**
     * The host's front door and whether 80 and 443 are still served beside
     * it (#E200). Optional here though the row always has them: absent reads
     * as `none` and `open`.
     */
    frontDoor: z.enum(HOST_FRONT_DOORS).optional(),
    publicListeners: z.enum(HOST_PUBLIC_LISTENERS).optional(),
    agentError: z.string().optional(),
    online: z.boolean(),
    /**
     * Past its `expiresAt` (#Q3138). Derived at read time, like `online`,
     * never stored.
     */
    overdue: z.boolean(),
    acceptedRuntimes: z.array(z.string()),
    /**
     * Whether the credential currently works. Optional and **cloudflare
     * only**: a bay row has no credential to check, and the UI already
     * branches on `type`.
     *
     * Two values and no `unknown`, because a cloudflare host cannot exist
     * without a passed check (#1629). Derived rather than stored, and the
     * expiry is applied at read time, so a token that expires at noon reads
     * invalid at noon rather than at the next midnight sweep. See
     * `HostCloudflareService.credentialStatus`.
     */
    credentialStatus: z.enum(["valid", "invalid"]).optional(),
    /**
     * The home project, whose members manage the host by their rank
     * (#E126). Absent for a host with no home, which only the instance
     * admin reaches.
     */
    project: z
      .object({
        id: z.integer(),
        title: z.string(),
        slug: z.string().optional(),
      })
      .optional(),
    /**
     * Who added or provisioned it. A provisioned server lives in that
     * person's cloud account, which is why a page names them.
     */
    creator: z.object({ id: z.uuid(), name: z.string() }).optional(),
    /**
     * The caller's effective host permissions in the home project
     * (`host:read`, `host:update`, ...), computed server-side by
     * `ProjectPermissions`: a page shows a control when this holds its
     * permission, and never recomputes a rank.
     */
    can: z.array(z.string()),
  });

export type HostResource = Infer<typeof hostResourceSchema>;

/**
 * A host plus the one cleartext copy of a secret Lore minted, if it
 * minted one.
 *
 * ⚠️ `secret` is **optional, and absent rather than empty** when Lore minted
 * nothing. A bay create and a bay rotate produce a secret shown once; a
 * cloudflare create produces none at all, because the user brought the
 * token. An empty string would have made "the secret dialog does not open"
 * rest on `Boolean("")`, an accident nobody pinned; an absent field makes
 * every caller handle it, and the spec asserts absence.
 *
 * The column stores a hash, so a caller that drops a present `secret` has to
 * rotate.
 */
export const mintedHostSchema = hostResourceSchema.extend({
  secret: z.string().optional(),
});

export type MintedHost = Infer<typeof mintedHostSchema>;
