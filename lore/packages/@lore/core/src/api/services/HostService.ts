import { $inject } from "alepha";
import { organizationMembers, RankService } from "alepha/api/organizations";
import { users } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { $repository, DbConflictError } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { BadRequestError, ConflictError, HttpError } from "alepha/server";

import { displayName } from "../../web/app/services/displayName.ts";
import { hostProjects } from "../entities/hostProjects.ts";
import { type Host, type HostType, hosts } from "../entities/hosts.ts";
import { projects } from "../entities/projects.ts";
import { HostCredentialRefused } from "../errors/HostCredentialRefused.ts";
import { acceptedRuntimes } from "../schemas/acceptedRuntimes.ts";
import { agentHostStatusOf } from "../schemas/agentHostStatus.ts";
import type { HostFrontDoorTokenFrame } from "../schemas/hostFrontDoorSchemas.ts";
import {
  type HostResource,
  hostResourceSchema,
} from "../schemas/hostResourceSchema.ts";
import {
  HOST_SLUG_MAX_LENGTH,
  HOST_SLUG_PATTERN,
} from "../schemas/hostSlugSchema.ts";
import {
  HOST_FEATURES,
  HOST_PROTOCOL_VERSION,
  type HostWelcomeFrame,
} from "../schemas/hostWelcomeFrameSchema.ts";
import type { OwnedHostResource } from "../schemas/ownedHostResourceSchema.ts";
import { ProjectPermissions } from "../security/ProjectPermissions.ts";
import { CredentialSealService } from "./CredentialSealService.ts";
import { HostInventoryService } from "./HostInventoryService.ts";
import { HostTokenService } from "./HostTokenService.ts";
import { HostTypeRegistry } from "./HostTypeRegistry.ts";
import { HostUsageRegistry } from "./HostUsageRegistry.ts";
import { LoreAudits } from "./LoreAudits.ts";
import { ProjectSecurityService } from "./ProjectSecurityService.ts";

/**
 * What a host IS, stated once: which runtimes its type runs, when it
 * counts as online, what may be read off it, how one is minted, and what
 * stands in the way of deleting it.
 *
 * The rules here are the ones folio #1194 fixed on 2026-09-04, as epic #E126
 * changed them: a host belongs to its home project, and who may act on it
 * is a rank there. The host controller, the project-side lending (#1837),
 * the admin backstop (#1838) and the app instances that point at a host
 * (#1767) all read them from here rather than restating them. Access itself
 * is not here: every host action goes through `$ownsProject` on the row.
 */
export class HostService {
  protected readonly hosts = $repository(hosts);
  protected readonly grants = $repository(hostProjects);
  protected readonly projects = $repository(projects);
  protected readonly members = $repository(organizationMembers);
  protected readonly users = $repository(users);
  protected readonly projectSecurity = $inject(ProjectSecurityService);
  protected readonly permissions = $inject(ProjectPermissions);
  protected readonly ranks = $inject(RankService);
  protected readonly tokens = $inject(HostTokenService);
  protected readonly inventories = $inject(HostInventoryService);
  protected readonly seal = $inject(CredentialSealService);
  protected readonly types = $inject(HostTypeRegistry);
  protected readonly usage = $inject(HostUsageRegistry);
  protected readonly audits = $inject(LoreAudits);
  protected readonly dateTime = $inject(DateTimeProvider);

  /**
   * How many instances {@link assertUnreferenced} names before it counts the
   * rest. Enough to act on, short of a paragraph.
   */
  protected readonly referenceNameLimit = 5;

  /**
   * The runtimes a host of this type can run, which is what epic #1's
   * runtime gate (#1598) refuses an artifact against.
   *
   * A property of the type, not of the row: a `bay` runs a Node process, a
   * `cloudflare` account runs a Worker, and nothing an owner can set changes
   * either.
   */
  acceptedRuntimes(type: HostType): string[] {
    // Delegated rather than inlined: the Deploy tab needs the same answer and
    // a browser cannot inject a service, so the mapping lives in a module both
    // sides read. See `schemas/acceptedRuntimes.ts`.
    return acceptedRuntimes(type);
  }

  /**
   * Whether the machine is connected right now, from the row's stamps.
   *
   * `connectedAt > disconnectedAt` says a connection opened and has not been
   * seen closing. That alone is not enough: the Durable Object hosting the
   * socket can lose the close event, so the second clause requires a frame
   * within twice the stats interval, which is the longest a healthy
   * connection stays silent. A machine that stopped pushing is offline
   * whatever the first clause says.
   */
  /**
   * Whether a throwaway host is past the expiry its TTL set (#Q3138).
   */
  isOverdue(host: Host, now = this.dateTime.nowMillis()): boolean {
    return !!host.expiresAt && Date.parse(host.expiresAt) <= now;
  }

  isOnline(host: Host, now = this.dateTime.nowMillis()): boolean {
    if (!host.connectedAt) {
      return false;
    }
    const connected = Date.parse(host.connectedAt);
    const disconnected = host.disconnectedAt
      ? Date.parse(host.disconnectedAt)
      : 0;
    if (!(connected > disconnected)) {
      return false;
    }
    const seen = host.lastSeenAt ? Date.parse(host.lastSeenAt) : connected;
    return now - seen <= host.statsIntervalSeconds * 2 * 1000;
  }

  /**
   * What a machine is told about its host: the `welcome` on connect and
   * the `config` on every switch change, same fields, wire format v1.
   */
  welcomeFrame(host: Host, type: HostWelcomeFrame["type"]): HostWelcomeFrame {
    return {
      type,
      protocol: HOST_PROTOCOL_VERSION,
      // Bay wire v1 keeps the key `estate` (see `hostWelcomeFrameSchema`).
      estate: { id: host.id, slug: host.slug },
      deployAllowed: host.deployAllowed,
      jobsAllowed: host.jobsAllowed,
      statsIntervalSeconds: host.statsIntervalSeconds,
      features: [...HOST_FEATURES],
      // Absent clears: Bay reads a missing list as "watch nothing".
      ...(host.watchUnits?.length ? { watchUnits: host.watchUnits } : {}),
      // Always said, `none` included, so a front door turned off reaches a
      // machine that cached `cloudflare` (#Q4859). Never the token.
      frontDoor:
        host.frontDoor === "cloudflare"
          ? {
              mode: "cloudflare",
              ...(host.tunnelId ? { tunnelId: host.tunnelId } : {}),
              publicListeners: host.publicListeners,
              ...(host.frontDoorDomains?.length
                ? { domains: host.frontDoorDomains }
                : {}),
            }
          : { mode: "none" },
    };
  }

  /**
   * The tunnel token in its own frame (#Q4859), sent after every `welcome`
   * of a front-door host and on a rotation; `undefined` when the host has
   * none. Opened here, at the moment of sending, and nowhere else.
   */
  async frontDoorTokenFrame(
    host: Host,
  ): Promise<HostFrontDoorTokenFrame | undefined> {
    if (
      host.type !== "bay" ||
      host.frontDoor !== "cloudflare" ||
      !host.tunnelId ||
      !host.tunnelToken
    ) {
      return undefined;
    }
    const token = await this.seal.open(
      host.tunnelToken,
      CredentialSealService.TUNNEL_PURPOSE,
    );
    return {
      type: "frontdoor-token",
      id: await this.frontDoorTokenFrameId(host),
      tunnelId: host.tunnelId,
      token,
    };
  }

  /**
   * The id of a host's token frame, derived from its sealed token: every
   * frame of one token has the same id, and a rotation gives a new one. Bay
   * echoes it in its ack, so an ack of a token the host no longer holds (an
   * answer to a welcome that raced a rotation) is told apart and ignored.
   * A UUID of version 8, the one RFC 9562 leaves to the application.
   */
  async frontDoorTokenFrameId(host: Host): Promise<string> {
    const digest = new Uint8Array(
      await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(`frontdoor-token:${host.tunnelToken ?? ""}`),
      ),
    );
    digest[6] = (digest[6]! & 0x0f) | 0x80;
    digest[8] = (digest[8]! & 0x3f) | 0x80;
    const hex = Array.from(digest.subarray(0, 16), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
  }

  /**
   * Projects a row into what a member of its home project may see. The home
   * project and the caller's `can` are added by {@link present}.
   *
   * No credential crosses, of either kind: `hostResourceSchema` is a
   * `pick` allowlist and parsing strips everything outside it, so a column
   * added to the row reaches a browser only when somebody adds a line there
   * on purpose (#1629).
   */
  toResource(host: Host): HostResource {
    const agent = agentHostStatusOf(host);
    return hostResourceSchema.parse({
      can: [],
      ...host,
      ...(agent.status ? { agentStatus: agent.status } : {}),
      ...(agent.error ? { agentError: agent.error } : {}),
      online: this.isOnline(host),
      overdue: this.isOverdue(host),
      acceptedRuntimes: this.acceptedRuntimes(host.type),
      credentialStatus: this.types.credentialStatus(host),
    });
  }

  /**
   * Mints a `bay` host in its home project, and hands back the only
   * cleartext copy of its secret that will ever exist.
   *
   * One path for every entry point (the project's Settings, `lore host
   * add`, `lore host provision`), so they cannot disagree about
   * normalisation, uniqueness or the audit row. `(projectId, slug)` is
   * unique: the `findOne` in {@link claimSlug} names the clash in a message
   * the caller reads, and the `DbConflictError` catch covers the window
   * between that read and the insert. The index guarantees integrity; the
   * check explains it.
   *
   * `ownerUserId` is the cascade anchor, the home project's owner, and
   * `createdBy` the caller (#Q3278).
   */
  async createBay(
    user: UserAccountToken,
    projectId: number,
    input: { slug: string; label?: string },
  ): Promise<{ host: Host; secret: string }> {
    const slug = await this.claimSlug(projectId, input.slug);
    const anchor = await this.anchorOf(projectId);
    const minted = await this.tokens.mint();
    try {
      const host = await this.hosts.create({
        ownerUserId: anchor,
        projectId,
        createdBy: user.id,
        type: "bay",
        slug,
        label: input.label?.trim() || undefined,
        secretHash: minted.hash,
        secretPrefix: minted.prefix,
      });

      // A host is a credential, so its whole life is audited and kept
      // longer than the rest, see `LoreAudits`.
      await this.audits.host.logSuccess("create", {
        ...this.audits.actor(user),
        ...this.audits.scope(projectId),
        resourceType: "host",
        resourceId: host.id,
        description: host.slug,
      });

      return { host, secret: minted.secret };
    } catch (error) {
      if (error instanceof DbConflictError) {
        throw new ConflictError(await this.explainConflict(projectId, slug));
      }
      throw error;
    }
  }

  /**
   * Creates a `cloudflare` host from a token its owner pasted, after
   * proving that token against the account it names.
   *
   * ⚠️ **The check runs before the insert, and a failure leaves no row**
   * (owner's ruling, 2026-09-06: "add host, Cloudflare, paste the token,
   * checking, OK"). There is no create-then-set path and no half-made
   * host, which is what lets `credentialStatus` have two values instead of
   * three: a cloudflare host that exists has passed at least once, and
   * `credentialCheckedAt` is written in the same insert.
   *
   * It mints nothing. `createBay` hands back the one cleartext copy of a
   * secret Lore generated; here the owner already holds the token, so the
   * response carries no `secret` at all and the UI must not open its
   * reveal dialog (#1865).
   *
   * `deployAllowed` is **true** at creation, unlike bay. A fresh machine is
   * stats-only until its owner says otherwise; a Cloudflare account has no
   * stats phase and exists to be deployed to, and the lending is what gates
   * who may use it. The switch stays as the owner's kill switch.
   */
  async createCloudflare(
    user: UserAccountToken,
    projectId: number,
    input: { slug: string; label?: string; accountId: string; token: string },
  ): Promise<{ host: Host }> {
    const slug = await this.claimSlug(projectId, input.slug);
    const anchor = await this.anchorOf(projectId);
    const check = await this.assertCredential(input);

    try {
      const host = await this.hosts.create({
        ownerUserId: anchor,
        projectId,
        createdBy: user.id,
        type: "cloudflare",
        slug,
        label: input.label?.trim() || undefined,
        accountId: input.accountId,
        secretPrefix: this.types.mask("cloudflare", input.token),
        credential: await this.seal.seal(
          input.token,
          CredentialSealService.HOST_PURPOSE,
        ),
        credentialKeyVersion: CredentialSealService.KEY_VERSION,
        credentialCheckedAt: this.dateTime.now().toISOString(),
        credentialExpiresAt: check.expiresAt,
        // A Cloudflare account is a deploy destination and nothing else.
        deployAllowed: true,
      });

      await this.audits.host.logSuccess("create", {
        ...this.audits.actor(user),
        ...this.audits.scope(projectId),
        resourceType: "host",
        resourceId: host.id,
        description: host.slug,
      });

      return { host };
    } catch (error) {
      if (error instanceof DbConflictError) {
        throw new ConflictError(await this.explainConflict(projectId, slug));
      }
      throw error;
    }
  }

  /**
   * Replaces the token on a cloudflare host, all or nothing.
   *
   * ⚠️ **A failed check leaves the row exactly as it was**: the old
   * credential stays sealed, the check fields are not cleared, and the
   * failure is the response rather than the row. The token the owner already
   * had keeps working, which is the whole point of checking before writing.
   *
   * Write-only, and audited as `rotate`: no GET returns the token and no
   * PATCH carries it, so replacing is never a read-modify-write through the
   * client. The UI says "Replace token"; the Activity filter does not grow a
   * verb for it.
   */
  async replaceCredential(
    user: UserAccountToken,
    host: Host,
    token: string,
  ): Promise<Host> {
    if (host.type !== "cloudflare") {
      throw new BadRequestError(
        "Only a cloudflare host holds a token you pasted; a bay secret is rotated, not replaced",
      );
    }
    if (!host.accountId) {
      throw new BadRequestError(
        "This host has no Cloudflare account id to check a token against",
      );
    }

    const check = await this.assertCredential({
      accountId: host.accountId,
      token,
    });

    await this.hosts.updateById(host.id, {
      secretPrefix: this.types.mask("cloudflare", token),
      credential: await this.seal.seal(
        token,
        CredentialSealService.HOST_PURPOSE,
      ),
      credentialKeyVersion: CredentialSealService.KEY_VERSION,
      credentialCheckedAt: this.dateTime.now().toISOString(),
      credentialError: null,
      credentialExpiresAt: check.expiresAt ?? null,
    });

    // The same verb and the same severity as a bay rotation: "when was this
    // credential last changed" is the question asked after a leak is found,
    // and it is one question whichever kind of credential it was.
    await this.audits.host.logSuccess("rotate", {
      ...this.audits.actor(user),
      severity: "warning",
      resourceType: "host",
      resourceId: host.id,
      description: host.slug,
    });

    return this.hosts.getOne({ where: { id: { eq: host.id } } });
  }

  /**
   * Runs the credential check and turns anything but a pass into a refusal.
   *
   * A `failed` and an `inconclusive` both refuse the save, and what differs
   * is the sentence the caller reads: one names what Cloudflare refused and
   * is the owner's to fix, the other says Cloudflare could not be reached
   * and to try again. Both are written by the probe (#1630), so this only
   * has to not flatten them.
   *
   * ⚠️ Neither writes anything. On a create there is no row yet; on a
   * replace the row is left exactly as it was, which is what "all or
   * nothing" means: writing "invalid" for an unreachable Cloudflare would be
   * a lie that outlives the outage.
   */
  protected async assertCredential(input: {
    accountId: string;
    token: string;
  }): Promise<{ expiresAt?: string }> {
    const check = await this.types.check("cloudflare", input);
    if (check.outcome === "failed") {
      // `data.field` survives the round trip, which is what lets the dialog
      // put the message beside the field it concerns (#1865).
      throw new HostCredentialRefused(
        { field: check.field },
        { message: check.message },
      );
    }
    if (check.outcome === "inconclusive") {
      throw new HttpError({ status: 400 }, { message: check.message });
    }
    return { expiresAt: check.expiresAt };
  }

  /**
   * Normalises a slug, then checks it.
   *
   * Normalised BEFORE it is validated, like an app name: `hostSlugSchema`
   * carries the length only, so `"  OVH-1 "` reaches this as typed and
   * leaves as `ovh-1`. Lowercasing rather than refusing is deliberate, since
   * the case is not a distinction anyone means.
   */
  normalizeSlug(raw: string): string {
    const slug = raw.trim().toLowerCase();
    if (
      !slug ||
      slug.length > HOST_SLUG_MAX_LENGTH ||
      !HOST_SLUG_PATTERN.test(slug)
    ) {
      throw new BadRequestError(
        "A host slug is lowercase letters, digits and hyphens, like ovh-1",
      );
    }
    return slug;
  }

  /**
   * Refuses to delete a host, or detach it from a project, while an app
   * instance, a stack or a stack environment points at it.
   *
   * The rule, from folio #1194: never cascade. Cascading silently breaks other
   * people's projects, while refusing forces a visible repoint or removal in
   * each one. That is why `app_instances.hostId` is `set null` at the
   * database and this check exists above it: the constraint is there for an
   * account deletion, the refusal is there for everything else.
   *
   * With a `projectId` the question is narrower: only that project's instances
   * block a detach. Without one, any instance anywhere blocks a delete.
   *
   * The message names the instances (`acme/production, acme/staging`) rather
   * than counting them, because the operator's next action is to open each one
   * and repoint it. Capped so a project with fifty instances does not answer
   * with a paragraph.
   *
   * The one deliberate exception is the deletion of the account a host
   * with no home is anchored on, which cascades through `hosts.ownerUserId`
   * without passing here: account deletion must not be blockable by other
   * people's projects. A homed host's anchor is its project's owner, who
   * cannot delete their account while they own it.
   */
  async assertUnreferenced(hostId: string, projectId?: number): Promise<void> {
    const named = await this.usage.references(hostId, projectId);
    if (named.length === 0) {
      return;
    }

    const rest = named.length - this.referenceNameLimit;
    throw new ConflictError(
      `This host is still the deploy target of ${named
        .slice(0, this.referenceNameLimit)
        .join(", ")}${
        rest > 0 ? ` and ${rest} more` : ""
      }. Repoint or remove ${named.length === 1 ? "it" : "them"} first.`,
    );
  }

  /**
   * Lets go of what pins this host in each of these projects, once they
   * lost it (#Q4652): its loan withdrawn, the host deleted, or moved out of
   * its home. Call it after the change. A pin names a host by slug or by
   * id, as a run resolves it: a project that still reaches a host of the
   * same slug, its own or another loan, keeps its slug pins, since they
   * still resolve. The answer is what each project unpinned, for its audit
   * row; a project that unpinned nothing is absent.
   *
   * Not a transaction (D1 has none): the change has already landed, and a
   * pin left behind by a failure here fails its run as before, saying why.
   */
  async releasePins(
    host: { id: string; slug: string },
    projectIds: number[],
  ): Promise<Map<number, string[]>> {
    const released = new Map<number, string[]>();
    for (const projectId of new Set(projectIds)) {
      const values = (await this.reachesSlug(projectId, host.slug))
        ? [host.id]
        : [host.id, host.slug];
      const names = await this.usage.releasePins(values, projectId);
      if (names.length) released.set(projectId, names);
    }
    return released;
  }

  /**
   * Gives a host a new slug (#Q4677), for its managers (`updateHost`) and
   * for the instance admin (`adminRenameHost`, #Q3664). The slug is
   * normalised and must be free in the host's home project; a host with no
   * home is checked against its owner's other homeless hosts.
   *
   * Nothing on the machine depends on it: Bay authenticates with its secret,
   * and the slug it prints is a copy of the last `welcome` or `config`
   * frame, which the caller pushes (an offline machine learns it at its next
   * `welcome`): not here, since the real transport injects this service.
   * Lore's relations key on the host's id.
   * What names a host by slug as text (a prompt's pin and its queued runs,
   * a monitor's grace window) follows the rename in every project that
   * reaches the host ({@link HostUsageRegistry.renamePins}); deploy history
   * keeps the slug it was deployed under. A new slug that one of those
   * projects already reaches through another host is refused. The answer is what each project repointed, for the
   * audit row; a project that repointed nothing is absent.
   */
  async rename(
    host: Host,
    raw: string,
  ): Promise<{ slug: string; repointed: Map<number, string[]> }> {
    const from = host.slug;
    let slug = this.normalizeSlug(raw);
    if (slug === from) return { slug, repointed: new Map() };
    if (host.projectId != null) {
      slug = await this.claimSlug(host.projectId, slug);
    } else {
      const clash = await this.hosts.findOne({
        where: {
          projectId: { isNull: true },
          ownerUserId: { eq: host.ownerUserId },
          slug: { eq: slug },
        },
      });
      if (clash) {
        throw new ConflictError(
          `This host's owner already has a host named "${slug}"`,
        );
      }
    }
    // A project that reaches this host and already another one of the new
    // slug would resolve that slug to either: refused, rather than move
    // its pins onto a host nobody chose.
    const reaching = [...new Set(await this.projectsReaching(host))];
    for (const projectId of reaching) {
      if (await this.reachesSlug(projectId, slug)) {
        const project = await this.projects.findById(projectId);
        throw new ConflictError(
          `${project?.title ?? "A project this host is lent to"} already reaches a host named "${slug}"`,
        );
      }
    }
    try {
      await this.hosts.updateById(host.id, { slug });
    } catch (error) {
      // The window between the read above and this write.
      if (error instanceof DbConflictError && host.projectId != null) {
        throw new ConflictError(await this.slugTaken(host.projectId, slug));
      }
      throw error;
    }
    const repointed = new Map<number, string[]>();
    for (const projectId of reaching) {
      // A project that still reaches another host of the old slug keeps its
      // pins: they resolve to that host, as they did before.
      if (await this.reachesSlug(projectId, from)) continue;
      const names = await this.usage.renamePins(from, slug, projectId);
      if (names.length) repointed.set(projectId, names);
    }
    return { slug, repointed };
  }

  /**
   * Clears a project's default deploy host when it is this one (#Q4698):
   * the host's loan there ended, or somebody cleared it by hand. Kept, it
   * would come back silently the day the host is lent here again.
   */
  async clearDefaultDeploy(hostId: string, projectId: number): Promise<void> {
    const project = await this.projects.findOne({
      where: { id: { eq: projectId } },
    });
    if (project?.defaultDeployHostId === hostId) {
      await this.projects.updateById(projectId, {
        defaultDeployHostId: null as never,
      });
    }
  }

  /**
   * A deleted host's `delete` row, once per project that unpinned
   * something, on its own Activity page: the delete's own row is app-layer, read on no project's feed.
   */
  async logUnpinned(
    unpinned: Map<number, string[]>,
    host: { id: string; slug: string },
    user: UserAccountToken,
  ): Promise<void> {
    for (const [projectId, names] of unpinned) {
      await this.audits.host.logSuccess("delete", {
        ...this.audits.actor(user),
        ...this.audits.scope(projectId),
        severity: "warning",
        resourceType: "host",
        resourceId: host.id,
        description: host.slug,
        metadata: { unpinned: names },
      });
    }
  }

  /**
   * The projects that reach a host: its home, and those it is lent to.
   * Read before a delete, whose cascade drops the loans.
   */
  async projectsReaching(host: Host): Promise<number[]> {
    const loans = await this.grants.findMany({
      where: { hostId: { eq: host.id } },
      columns: ["projectId"],
    });
    return [
      ...(host.projectId == null ? [] : [host.projectId]),
      ...loans.map((loan) => loan.projectId),
    ];
  }

  /**
   * Whether a project still has a host of this slug: homed there, or lent.
   */
  protected async reachesSlug(projectId: number, slug: string) {
    const own = await this.hosts.findOne({
      where: { projectId: { eq: projectId }, slug: { eq: slug } },
    });
    if (own) return true;
    const loans = await this.grants.findMany({
      where: { projectId: { eq: projectId } },
      columns: ["hostId"],
    });
    if (!loans.length) return false;
    const lent = await this.hosts.findOne({
      where: {
        id: { inArray: loans.map((loan) => loan.hostId) },
        slug: { eq: slug },
      },
    });
    return !!lent;
  }

  /**
   * The list with the projects each host is lent to (#1838), its home
   * project, who added it, and what the caller may do with it.
   *
   * A few queries for the whole list, never one per row. A project deleted
   * since the loan is left out by the repository's own soft-delete filter,
   * and its grant is left alone: the row cascades when the project is
   * really gone.
   */
  async withLoans(
    owned: Host[],
    user: UserAccountToken,
  ): Promise<OwnedHostResource[]> {
    if (owned.length === 0) {
      return [];
    }
    const presented = await this.present(owned, user);
    const hostIds = owned.map((host) => host.id);
    const grants = await this.grants.findMany({
      where: { hostId: { inArray: hostIds } },
      orderBy: [{ column: "createdAt", direction: "asc" }],
    });
    // One more query for the whole list, never one per row: the denormalised
    // `appCount` exists so this costs no JSON parsing either.
    const summaries = await this.inventories.summariesFor(hostIds);
    const projectIds = [...new Set(grants.map((grant) => grant.projectId))];
    const rows = projectIds.length
      ? await this.projects.findMany({
          where: { id: { inArray: projectIds } },
          columns: ["id", "title", "slug"],
        })
      : [];
    const named = new Map(rows.map((project) => [project.id, project]));

    return owned.map((host, index) => ({
      ...presented[index]!,
      ...(summaries.has(host.id) ? { inventory: summaries.get(host.id) } : {}),
      projects: grants
        .filter((grant) => grant.hostId === host.id)
        .flatMap((grant) => {
          const project = named.get(grant.projectId);
          return project
            ? [
                {
                  id: project.id,
                  title: project.title,
                  ...(project.slug ? { slug: project.slug } : {}),
                  lentAt: String(grant.createdAt),
                },
              ]
            : [];
        }),
    }));
  }

  /**
   * Normalises a slug and proves it is free in this home project.
   */
  async claimSlug(projectId: number, raw: string): Promise<string> {
    const slug = this.normalizeSlug(raw);
    const clash = await this.hosts.findOne({
      where: { projectId: { eq: projectId }, slug: { eq: slug } },
    });
    if (clash) {
      throw new ConflictError(await this.slugTaken(projectId, slug));
    }
    return slug;
  }

  protected async slugTaken(projectId: number, slug: string): Promise<string> {
    const project = await this.projects.findById(projectId);
    return `${project?.title ?? "This project"} already has a host named "${slug}"`;
  }

  /**
   * Works out which unique index refused the insert, and says so.
   *
   * `hosts` carries two: `(projectId, slug)` and `secretHash`. The first
   * says "the project already has this host", the second says "try again
   * and you will get a different secret", and answering the first to the
   * second case would send somebody looking for a host that does not
   * exist.
   */
  protected async explainConflict(
    projectId: number,
    slug: string,
  ): Promise<string> {
    const clash = await this.hosts.findOne({
      where: { projectId: { eq: projectId }, slug: { eq: slug } },
    });
    return clash
      ? this.slugTaken(projectId, slug)
      : "Could not mint a unique secret for this host, retry.";
  }

  /**
   * Give a host a new home project, for a move by its managers or an
   * assign by the instance admin (#Q3280). The caller has gated who may;
   * this holds what must be true of the target and of the row.
   *
   * - Any project may be the target, Ship on or off (#E166, #Q4099): a host
   *   is core's, managed from Settings > Hosts, and a project may exist only
   *   to hold hosts and lend them.
   * - `(projectId, slug)` is unique, and a move keeps the slug: renaming
   *   is {@link rename}'s, asked for on its own. A collision is refused.
   * - Loans, the secret, the credential, the command queue, the inventory
   *   and the stats series stay on the row: the machine notices nothing.
   * - `projectId` and the `ownerUserId` anchor change in ONE statement whose
   *   WHERE names the home being left, so there is no half-moved state and
   *   two movers cannot both win.
   */
  async rehome(
    host: Host,
    targetProjectId: number,
  ): Promise<{ host: Host; from?: number }> {
    if (host.projectId === targetProjectId) {
      throw new BadRequestError("The host is already in this project");
    }
    const target = await this.projects.findById(targetProjectId);
    if (!target) {
      throw new BadRequestError("No such project");
    }
    // Any project may be a host's home, Ship on or off (#E166): a host is
    // core's, and a project may exist only to store hosts and lend them.
    const clash = await this.hosts.findOne({
      where: { projectId: { eq: targetProjectId }, slug: { eq: host.slug } },
    });
    if (clash) {
      throw new ConflictError(
        `${target.title} already has a host named "${host.slug}": rename the host first`,
      );
    }
    const anchor = await this.anchorOf(targetProjectId);
    const moved = await this.hosts.updateMany(
      {
        id: { eq: host.id },
        projectId: { eq: host.projectId },
      },
      { projectId: targetProjectId, ownerUserId: anchor },
    );
    if (moved.length === 0) {
      throw new ConflictError(
        "The host changed project meanwhile; read it again",
      );
    }
    return {
      host: await this.hosts.getById(host.id),
      from: host.projectId,
    };
  }

  /**
   * The projects a host is lent to, oldest loan first, by name.
   */
  async loansOf(
    hostId: string,
  ): Promise<Array<{ id: number; title: string; slug?: string }>> {
    const grants = await this.grants.findMany({
      where: { hostId: { eq: hostId } },
      orderBy: [{ column: "createdAt", direction: "asc" }],
    });
    if (grants.length === 0) {
      return [];
    }
    const rows = await this.projects.findMany({
      where: { id: { inArray: grants.map((grant) => grant.projectId) } },
      columns: ["id", "title", "slug"],
    });
    return grants.flatMap((grant) => {
      const project = rows.find((row) => row.id === grant.projectId);
      return project
        ? [
            {
              id: project.id,
              title: project.title,
              ...(project.slug ? { slug: project.slug } : {}),
            },
          ]
        : [];
    });
  }

  /**
   * The user id of a project's owner: the cascade anchor of a host homed
   * there (#Q3278). Refused for a project with no owner, which cannot hold
   * a host that must outlive its creator.
   */
  async anchorOf(projectId: number): Promise<string> {
    const owner = await this.ownerOf(projectId);
    if (!owner) {
      throw new BadRequestError("This project has no owner to hold a host");
    }
    return owner;
  }

  /**
   * The user id of a project's owner, or undefined for a project with none.
   */
  async ownerOf(projectId: number): Promise<string | undefined> {
    const project = await this.projects.findById(projectId);
    if (!project?.organizationId) return undefined;
    const owner = await this.members.findOne({
      where: {
        organizationId: { eq: project.organizationId },
        rank: { eq: "owner" },
      },
    });
    return owner?.userId;
  }

  /**
   * The caller's effective host permissions in a project (application AND
   * rank AND capability), through `ProjectPermissions`, the one place that
   * computes them. Empty for somebody who is not a member.
   */
  async hostPermissionsIn(
    projectId: number,
    user: UserAccountToken,
  ): Promise<string[]> {
    const organizationId =
      await this.projectSecurity.organizationIdOf(projectId);
    const member = await this.members.findOne({
      where: {
        organizationId: { eq: organizationId },
        userId: { eq: user.id },
      },
    });
    if (!member && !this.projectSecurity.bypassesMembership(user)) {
      return [];
    }
    const { permissions } = await this.permissions.of(
      projectId,
      user,
      member ?? undefined,
    );
    return permissions.filter((permission) => permission.startsWith("host:"));
  }

  /**
   * Rows as resources, each with its home project, who added it, and the
   * caller's `can` in that project. One read of the projects and one of the
   * creators for the whole list; the permissions are computed once per home
   * project.
   */
  async present(rows: Host[], user: UserAccountToken): Promise<HostResource[]> {
    const projectIds = [
      ...new Set(
        rows.flatMap((row) => (row.projectId == null ? [] : [row.projectId])),
      ),
    ];
    const creatorIds = [
      ...new Set(rows.flatMap((row) => (row.createdBy ? [row.createdBy] : []))),
    ];
    const [homes, creators] = await Promise.all([
      projectIds.length
        ? this.projects.findMany({
            where: { id: { inArray: projectIds } },
            columns: ["id", "title", "slug"],
          })
        : [],
      creatorIds.length
        ? this.users.findMany({ where: { id: { inArray: creatorIds } } })
        : [],
    ]);
    const can = new Map<number, string[]>();
    for (const projectId of projectIds) {
      can.set(projectId, await this.hostPermissionsIn(projectId, user));
    }
    return rows.map((row) => {
      const home = homes.find((project) => project.id === row.projectId);
      const creator = creators.find((it) => it.id === row.createdBy);
      return {
        ...this.toResource(row),
        ...(home
          ? {
              project: {
                id: home.id,
                title: home.title,
                ...(home.slug ? { slug: home.slug } : {}),
              },
            }
          : {}),
        ...(creator
          ? { creator: { id: creator.id, name: displayName(creator) } }
          : {}),
        can: row.projectId == null ? [] : (can.get(row.projectId) ?? []),
      };
    });
  }

  /**
   * The page a message about this host links to, as a path from the app's
   * root: a `bay` host's console under its home project, a `cloudflare`
   * one's row in that project's hosts list (it has no console). Hosts have
   * no account page since #E126, and every host has a home since #Q3627.
   */
  async pagePath(host: Host): Promise<string> {
    const home = await this.projects.findById(host.projectId);
    if (!home?.slug) {
      return "/admin/hosts";
    }
    return host.type === "bay"
      ? `/${home.slug}/hosts/${host.slug}`
      : `/${home.slug}/settings/hosts`;
  }
}
