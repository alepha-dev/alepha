import {
  CredentialSealService,
  HostCommandTransport,
  HostFrontDoorRegistry,
  HostInventoryService,
  HostService,
  HostTypeRegistry,
  HostUsageRegistry,
} from "@lore/core/api";
import { type Host, hostProjects, hosts } from "@lore/core/schemas";
import { $inject, AlephaError } from "alepha";
import { users } from "alepha/api/users";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";
import { BadRequestError, ConflictError } from "alepha/server";

import { appInstances } from "../entities/appInstances.ts";
import {
  type FrontDoorDnsRecord,
  frontDoorDnsRecords,
} from "../entities/frontDoorDnsRecords.ts";
import { stackEnvironmentRoutes } from "../entities/stackEnvironmentRoutes.ts";
import { stackEnvironments } from "../entities/stackEnvironments.ts";
import { stacks } from "../entities/stacks.ts";
import {
  CloudflareApiError,
  CloudflareTunnelApi,
} from "./CloudflareTunnelApi.ts";

/**
 * The Cloudflare account a front door works in: its id and its API token,
 * opened for the call at hand and never kept.
 */
export interface FrontDoorAccount {
  accountId: string;
  token: string;
}

/**
 * A host's front door (#E200, #Q4859): turned on, it is a remotely-managed
 * Cloudflare Tunnel Lore creates in the account of a `cloudflare` host, whose
 * token the machine's `cloudflared` replicas run with; turned off or deleted,
 * Lore removes the DNS records it wrote and the tunnel.
 *
 * ⚠️ Two tokens, never confused. The Cloudflare host's API token writes the
 * tunnel, its ingress and the DNS, and never leaves Lore. The tunnel token is
 * what the machine runs with, sealed on the host row and sent in its own
 * frame. Neither is ever logged, returned or put in an error.
 *
 * Every Cloudflare failure is shown on the host (`frontDoorError`) and
 * thrown with Cloudflare's own answer: nothing is swallowed.
 */
export class HostFrontDoorService {
  /**
   * Cloudflare's Tunnel Health Alert (#Q4863): it has no per-tunnel filter,
   * so one policy covers every tunnel of the account.
   */
  static readonly HEALTH_ALERT_TYPE = "tunnel_health_event";
  static readonly HEALTH_ALERT_NAME = "Lore: Cloudflare Tunnel health";

  /**
   * The record id of an adopt row written before Lore's CNAME exists:
   * restore has no CNAME to delete for it.
   */
  static readonly PENDING_RECORD = "pending";

  protected readonly log = $logger();
  protected readonly hosts = $repository(hosts);
  protected readonly grants = $repository(hostProjects);
  protected readonly records = $repository(frontDoorDnsRecords);
  protected readonly instances = $repository(appInstances);
  protected readonly stackRows = $repository(stacks);
  protected readonly environments = $repository(stackEnvironments);
  protected readonly routes = $repository(stackEnvironmentRoutes);
  protected readonly users = $repository(users);
  protected readonly api = $inject(CloudflareTunnelApi);
  protected readonly seal = $inject(CredentialSealService);
  protected readonly transport = $inject(HostCommandTransport);
  protected readonly service = $inject(HostService);
  protected readonly inventories = $inject(HostInventoryService);
  protected readonly types = $inject(HostTypeRegistry);
  protected readonly usage = $inject(HostUsageRegistry);
  protected readonly registry = $inject(HostFrontDoorRegistry);

  constructor() {
    this.registry.register({
      teardown: (host) =>
        this.teardown(host).catch(async (error: unknown) => {
          throw await this.refused(host, error);
        }),
      acknowledged: (host) => this.cutStaleConnectors(host),
    });
    // A Cloudflare host a front door works in cannot be deleted from under
    // it: the tunnel, its ingress and the DNS would be left with no token.
    this.usage.registerReferences((hostId, projectId) =>
      this.frontDoorsUsing(hostId, projectId),
    );
  }

  /**
   * Turns the front door on: refused unless the machine reported it can run
   * one, and unless the Cloudflare host is in this host's project, by home
   * or by loan, with a valid token. Creates the tunnel, writes an ingress
   * that answers 404 to everything until a hostname is routed, stores the
   * sealed tunnel token, and tells the machine: `config`, then the token.
   */
  async enable(host: Host, cloudflareHostId: string): Promise<Host> {
    if (host.type !== "bay") {
      throw new BadRequestError("Only a Bay host has a front door");
    }
    if (host.frontDoor === "cloudflare") {
      throw new ConflictError("This host's front door is already Cloudflare");
    }
    await this.assertSupported(host);
    const cloudflare = await this.cloudflareHost(host, cloudflareHostId);
    const account = await this.accountOf(cloudflare);

    let tunnelId: string | undefined;
    try {
      ({ id: tunnelId } = await this.api.createTunnel(
        account.token,
        account.accountId,
        this.tunnelName(host),
      ));
      await this.api.putIngress(account.token, account.accountId, tunnelId, []);
      const tunnelToken = await this.api.tunnelToken(
        account.token,
        account.accountId,
        tunnelId,
      );
      await this.hosts.updateById(host.id, {
        frontDoor: "cloudflare",
        frontDoorHostId: cloudflare.id,
        tunnelId,
        tunnelToken: await this.seal.seal(
          tunnelToken,
          CredentialSealService.TUNNEL_PURPOSE,
        ),
        tunnelTokenKeyVersion: CredentialSealService.KEY_VERSION,
        tunnelTokenAckAt: null,
        tunnelStaleConnectors: null,
        publicListeners: "open",
        frontDoorError: null,
      });
    } catch (error) {
      if (tunnelId) {
        // A tunnel Lore created and cannot record is deleted, best effort:
        // nothing would ever remove it otherwise.
        await this.api
          .deleteTunnel(account.token, account.accountId, tunnelId)
          .catch(() => undefined);
      }
      throw await this.refused(host, error);
    }
    const enabled = await this.hosts.getById(host.id);
    await this.tell(enabled);
    return enabled;
  }

  /**
   * Cloudflare's Tunnel Health Alert for the front door's account, by email
   * to the instance's admins: created once per account, found again by its
   * name and alert type, never per host, since the policy covers every
   * tunnel of the account. Best effort: a token without Notifications: Edit
   * leaves the front door on, with Cloudflare's refusal kept on the host.
   */
  async ensureHealthAlert(host: Host): Promise<void> {
    if (!host.frontDoorHostId) return;
    try {
      const admins = await this.users.findMany({
        where: {
          roles: { arrayContains: ["admin"] },
          enabled: { eq: true },
        },
        limit: 20,
      });
      const emails = [
        ...new Set(
          admins.map((admin) => admin.email).filter((email) => !!email),
        ),
      ] as string[];
      if (emails.length === 0) return;
      const cloudflare = await this.cloudflareHost(host, host.frontDoorHostId);
      const account = await this.accountOf(cloudflare);
      const existing = await this.api.notificationPolicies(
        account.token,
        account.accountId,
        HostFrontDoorService.HEALTH_ALERT_TYPE,
      );
      if (
        existing.some(
          (policy) => policy.name === HostFrontDoorService.HEALTH_ALERT_NAME,
        )
      ) {
        return;
      }
      await this.api.createNotificationPolicy(
        account.token,
        account.accountId,
        {
          name: HostFrontDoorService.HEALTH_ALERT_NAME,
          alertType: HostFrontDoorService.HEALTH_ALERT_TYPE,
          emails: emails.sort(),
          description:
            "Created by Lore when a host's front door was turned on: a tunnel of this account is degraded or down.",
        },
      );
    } catch (error) {
      await this.refused(host, error).catch(() => undefined);
    }
  }

  /**
   * Turns the front door off: the machine is told first (it stops its
   * replicas and, on its next reload, reopens 80 and 443), then the DNS
   * records Lore wrote are removed, an adopted domain's previous record
   * written back, then the tunnel.
   */
  async disable(host: Host): Promise<Host> {
    if (host.frontDoor !== "cloudflare") {
      throw new ConflictError("This host has no front door to turn off");
    }
    await this.transport.push(
      { ...host, frontDoor: "none" },
      this.service.welcomeFrame({ ...host, frontDoor: "none" }, "config"),
    );
    try {
      await this.teardown(host);
    } catch (error) {
      // The host stays on Cloudflare, so its machine runs the tunnel again:
      // every adopted domain still points at it.
      await this.tell(host).catch(() => undefined);
      throw await this.refused(host, error);
    }
    await this.hosts.updateById(host.id, {
      frontDoor: "none",
      frontDoorHostId: null,
      tunnelId: null,
      tunnelToken: null,
      tunnelTokenKeyVersion: null,
      tunnelTokenAckAt: null,
      tunnelStaleConnectors: null,
      publicListeners: "open",
      frontDoorDomains: null,
      frontDoorError: null,
    });
    return this.hosts.getById(host.id);
  }

  /**
   * Opens or closes the host's public ports (#Q4874). Closed, the machine
   * serves HTTP through its tunnel only: no certificate, nothing on 80 or
   * 443, no test hostname, no raw TCP port. Closing is refused until the
   * machine acknowledged its tunnel token, since a host whose tunnel never
   * ran would serve nothing at all.
   */
  async setPublicListeners(
    host: Host,
    state: "open" | "closed",
  ): Promise<Host> {
    if (host.frontDoor !== "cloudflare") {
      throw new ConflictError(
        "Only a host behind a front door can close its public ports",
      );
    }
    if (state === "closed" && !host.tunnelTokenAckAt) {
      throw new ConflictError(
        "The machine has not confirmed its tunnel yet: closing its public ports now would leave it serving nothing. Wait until it is online and running the tunnel, then try again.",
      );
    }
    if (host.publicListeners === state) {
      return host;
    }
    await this.hosts.updateById(host.id, { publicListeners: state });
    const updated = await this.hosts.getById(host.id);
    await this.transport.push(
      updated,
      this.service.welcomeFrame(updated, "config"),
    );
    return updated;
  }

  /**
   * The domains Lore intends the host to serve (#Q4860): each app copy's
   * `domains` on this host, and each route of a stack environment that
   * deploys here (its own host, else its stack's). Lore's desired state,
   * never the machine's inventory: a Bay that reports a partial inventory
   * (a reinstall, a lost state file) must not shrink what the tunnel
   * serves. Test names under `sslip.io` are left out: they go when the
   * public ports close.
   */
  async desiredDomains(host: Host): Promise<string[]> {
    const [copies, own, defaults] = await Promise.all([
      this.instances.findMany({ where: { hostId: { eq: host.id } } }),
      this.environments.findMany({ where: { hostId: { eq: host.id } } }),
      this.stackRows.findMany({ where: { hostId: { eq: host.id } } }),
    ]);
    const inherited = defaults.length
      ? await this.environments.findMany({
          where: { stackId: { inArray: defaults.map((stack) => stack.id) } },
        })
      : [];
    const environmentIds = [
      ...own,
      ...inherited.filter((environment) => !environment.hostId),
    ].map((environment) => environment.id);
    const routed = environmentIds.length
      ? await this.routes.findMany({
          where: { environmentId: { inArray: environmentIds } },
        })
      : [];
    return [
      ...new Set(
        [
          ...copies.flatMap((copy) => copy.domains ?? []),
          ...routed.map((route) => route.domain),
        ]
          .map((domain) => domain.toLowerCase())
          .filter((domain) => !domain.endsWith(".sslip.io")),
      ),
    ].sort();
  }

  /**
   * Where the host's domains stand behind its front door (#Q4874): the
   * domains Lore intends it to serve, which of them are adopted, the ones
   * the machine serves that Lore does not hold ("served by Bay, unknown to
   * Lore", which the tunnel never carries), and whether Lore proposes
   * closing the public ports: once every intended domain is adopted and
   * the machine serves nothing Lore does not know, nothing needs 80 or 443.
   */
  async status(host: Host): Promise<{
    served: string[];
    adopted: string[];
    unadopted: string[];
    unknown: string[];
    closeProposed: boolean;
    replaced: Array<{ hostname: string; was: string }>;
  }> {
    const [served, inventory, rows] = await Promise.all([
      this.desiredDomains(host),
      this.inventories.findFor(host.id),
      this.records.findMany({ where: { hostId: { eq: host.id } } }),
    ]);
    const adopted = (host.frontDoorDomains ?? []).map((d) => d.toLowerCase());
    const unadopted = served.filter((domain) => !adopted.includes(domain));
    const unknown = [
      ...new Set(
        (inventory?.apps ?? [])
          .flatMap((app) => app.domains ?? [])
          .map((domain) => domain.toLowerCase())
          .filter(
            (domain) =>
              !domain.endsWith(".sslip.io") && !served.includes(domain),
          ),
      ),
    ].sort();
    return {
      served,
      adopted,
      unadopted,
      unknown,
      closeProposed:
        host.frontDoor === "cloudflare" &&
        host.publicListeners === "open" &&
        !!host.tunnelTokenAckAt &&
        unadopted.length === 0 &&
        unknown.length === 0,
      // What each adopted name had before Lore's CNAME, the break-glass
      // reference: what to put back by hand while Lore is down.
      replaced: rows
        .filter((row) => adopted.includes(row.hostname.toLowerCase()))
        .map((row) => ({
          hostname: row.hostname.toLowerCase(),
          was: this.describePrevious(row),
        }))
        .sort((a, b) => a.hostname.localeCompare(b.hostname)),
    };
  }

  /**
   * One line for what a name had before Lore took it over: its records as
   * `TYPE content`, proxied or not, then a Worker custom domain binding.
   */
  protected describePrevious(row: FrontDoorDnsRecord): string {
    const parts = (row.previous?.records ?? []).map(
      (record) =>
        `${record.type} ${record.content}${record.proxied ? " (proxied)" : ""}`,
    );
    const worker = row.previous?.worker;
    if (worker) {
      parts.push(
        `Worker ${worker.service}${worker.environment ? ` (${worker.environment})` : ""}`,
      );
    }
    return parts.length > 0 ? parts.join(", ") : "nothing";
  }

  /**
   * Gives the tunnel a new secret, on suspicion of a leak. Cloudflare keeps
   * replicas connected on the old one, so the connectors connected now are
   * kept on the row, and deleted once the machine acknowledges the new
   * token: it acknowledges after its replicas restarted on it, one at a
   * time, so the tunnel is never left without one.
   */
  async rotate(host: Host): Promise<Host> {
    const { account, tunnelId } = await this.frontDoorOf(host);
    try {
      const before = await this.api.connections(
        account.token,
        account.accountId,
        tunnelId,
      );
      const secret = Buffer.from(
        crypto.getRandomValues(new Uint8Array(32)),
      ).toString("base64");
      await this.api.rotateSecret(
        account.token,
        account.accountId,
        tunnelId,
        secret,
      );
      const tunnelToken = await this.api.tunnelToken(
        account.token,
        account.accountId,
        tunnelId,
      );
      await this.hosts.updateById(host.id, {
        tunnelToken: await this.seal.seal(
          tunnelToken,
          CredentialSealService.TUNNEL_PURPOSE,
        ),
        tunnelTokenKeyVersion: CredentialSealService.KEY_VERSION,
        tunnelTokenAckAt: null,
        tunnelStaleConnectors: before.map((it) => it.id).slice(0, 16),
        frontDoorError: null,
      });
    } catch (error) {
      throw await this.refused(host, error);
    }
    const rotated = await this.hosts.getById(host.id);
    const frame = await this.service.frontDoorTokenFrame(rotated);
    if (frame) {
      await this.transport.push(rotated, frame);
    }
    return rotated;
  }

  /**
   * The DNS records Lore wrote for the host, each removed by the id it was
   * written with and the previous record written back, then the tunnel's
   * connections and the tunnel. Called on disable and before the host row
   * is deleted.
   */
  async teardown(host: Host): Promise<void> {
    if (host.frontDoor !== "cloudflare" || !host.frontDoorHostId) {
      return;
    }
    const cloudflare = await this.hosts.findById(host.frontDoorHostId);
    if (!cloudflare) {
      throw new ConflictError(
        "The Cloudflare host this front door works in is gone: its tunnel and DNS records cannot be removed",
      );
    }
    const account = await this.accountOf(cloudflare);
    const rows = await this.records.findMany({
      where: { hostId: { eq: host.id } },
    });
    for (const row of rows) {
      await this.restore(account, row);
      await this.records.deleteById(row.id);
    }
    if (host.tunnelId) {
      await this.api.deleteConnections(
        account.token,
        account.accountId,
        host.tunnelId,
      );
      await this.api.deleteTunnel(
        account.token,
        account.accountId,
        host.tunnelId,
      );
    }
  }

  /**
   * A rotation's old connectors, cut once the machine holds the new token.
   * A failure is recorded on the host and the ids kept, so the next ack
   * tries again.
   */
  async cutStaleConnectors(host: Host): Promise<void> {
    const stale = host.tunnelStaleConnectors ?? [];
    if (!stale.length || !host.tunnelId) {
      return;
    }
    try {
      const { account, tunnelId } = await this.frontDoorOf(host);
      for (const connector of stale) {
        await this.api.deleteConnections(
          account.token,
          account.accountId,
          tunnelId,
          connector,
        );
      }
      await this.hosts.updateById(host.id, { tunnelStaleConnectors: null });
    } catch (error) {
      await this.refused(host, error);
    }
  }

  /**
   * The account and tunnel of a host whose front door is on.
   */
  async frontDoorOf(
    host: Host,
  ): Promise<{ account: FrontDoorAccount; tunnelId: string }> {
    if (
      host.frontDoor !== "cloudflare" ||
      !host.tunnelId ||
      !host.frontDoorHostId
    ) {
      throw new ConflictError("This host's front door is not Cloudflare");
    }
    const cloudflare = await this.hosts.findById(host.frontDoorHostId);
    if (!cloudflare) {
      throw new ConflictError(
        "The Cloudflare host this front door works in is gone",
      );
    }
    return {
      account: await this.accountOf(cloudflare),
      tunnelId: host.tunnelId,
    };
  }

  /**
   * The Cloudflare host's account and opened token. Refused when its token
   * does not count as valid, naming why.
   */
  async accountOf(cloudflare: Host): Promise<FrontDoorAccount> {
    if (
      cloudflare.type !== "cloudflare" ||
      !cloudflare.credential ||
      !cloudflare.accountId
    ) {
      throw new BadRequestError(`${cloudflare.slug} is not a Cloudflare host`);
    }
    if (this.types.credentialStatus(cloudflare) !== "valid") {
      throw new BadRequestError(
        `The token of ${cloudflare.slug} is not valid${
          cloudflare.credentialError ? `: ${cloudflare.credentialError}` : ""
        }`,
      );
    }
    return {
      accountId: cloudflare.accountId,
      token: await this.seal.open(
        cloudflare.credential,
        CredentialSealService.HOST_PURPOSE,
      ),
    };
  }

  /**
   * The tunnel's name at Cloudflare: the host's slug and the start of its
   * id, so two Lore instances or two hosts of one slug never collide.
   */
  tunnelName(host: Host): string {
    return `lore-${host.slug}-${host.id.slice(0, 8)}`;
  }

  /**
   * What the machine is told: the front door on `config`, then the token in
   * its own frame. Best effort, as every push is: an offline machine gets
   * both after its next `welcome`.
   */
  protected async tell(host: Host): Promise<void> {
    await this.transport.push(host, this.service.welcomeFrame(host, "config"));
    const frame = await this.service.frontDoorTokenFrame(host);
    if (frame) {
      await this.transport.push(host, frame);
    }
  }

  /**
   * Refused unless the machine's last inventory says it can run a front
   * door, with the machine's own reason when it cannot.
   */
  protected async assertSupported(host: Host): Promise<void> {
    const inventory = await this.inventories.findFor(host.id);
    const frontDoor = inventory?.machine.frontDoor;
    if (!frontDoor) {
      throw new BadRequestError(
        "This host has not reported whether it can run a front door: upgrade Bay, then try again once it is online",
      );
    }
    if (!frontDoor.supported) {
      throw new BadRequestError(
        `This host cannot run a front door: ${frontDoor.unsupported ?? "no reason given"}`,
      );
    }
  }

  /**
   * The Cloudflare host, which must be this host's project's, by home or
   * by loan: a front door never works in an account the project cannot
   * deploy to.
   */
  protected async cloudflareHost(host: Host, id: string): Promise<Host> {
    const cloudflare = await this.hosts.findById(id);
    if (!cloudflare || cloudflare.type !== "cloudflare") {
      throw new BadRequestError("Pick a Cloudflare host");
    }
    if (cloudflare.projectId !== host.projectId) {
      const lent =
        host.projectId !== null &&
        host.projectId !== undefined &&
        (await this.grants.findOne({
          where: {
            hostId: { eq: cloudflare.id },
            projectId: { eq: host.projectId },
          },
        }));
      if (!lent) {
        throw new BadRequestError(
          `${cloudflare.slug} is not a host of this project`,
        );
      }
    }
    return cloudflare;
  }

  /**
   * Puts a hostname back as it was before Lore wrote its CNAME (#Q4873):
   * the CNAME deleted, each recorded record written again, and a Worker
   * custom domain bound again (Cloudflare writes its record itself).
   */
  async restore(
    account: FrontDoorAccount,
    row: Pick<
      FrontDoorDnsRecord,
      "hostname" | "zoneId" | "recordId" | "previous"
    >,
  ): Promise<void> {
    // An adopt that failed before its CNAME existed has none to delete.
    if (row.recordId !== HostFrontDoorService.PENDING_RECORD) {
      await this.api.deleteDnsRecord(account.token, row.zoneId, row.recordId);
    }
    // Idempotent: a retry after a restore that failed half way skips what
    // the first attempt already wrote, which Cloudflare would refuse again.
    const present = await this.api.dnsRecords(
      account.token,
      row.zoneId,
      row.hostname,
    );
    for (const record of row.previous?.records ?? []) {
      if (
        present.some(
          (it) => it.type === record.type && it.content === record.content,
        )
      ) {
        continue;
      }
      await this.api.createDnsRecord(account.token, row.zoneId, {
        type: record.type,
        name: row.hostname,
        content: record.content,
        ...(record.proxied !== undefined ? { proxied: record.proxied } : {}),
        ...(record.ttl !== undefined ? { ttl: record.ttl } : {}),
      });
    }
    const worker = row.previous?.worker;
    if (worker) {
      await this.api.putWorkerDomain(account.token, account.accountId, {
        hostname: row.hostname,
        service: worker.service,
        zone_id: row.zoneId,
        ...(worker.environment ? { environment: worker.environment } : {}),
      });
    }
  }

  /**
   * Records a failure on the host and answers the error to throw: a
   * Cloudflare refusal becomes a 400 in Cloudflare's words, anything else
   * is thrown as it is.
   */
  protected async refused(host: Host, error: unknown): Promise<Error> {
    const message = error instanceof Error ? error.message : String(error);
    await this.hosts.updateById(host.id, {
      frontDoorError: message.slice(0, 1024),
    });
    this.log.warn("The front door failed", { hostId: host.id, message });
    if (error instanceof CloudflareApiError) {
      return new BadRequestError(message);
    }
    return error instanceof Error ? error : new AlephaError(message);
  }

  /**
   * The front doors working in a Cloudflare host, as the delete refusal
   * names them.
   */
  protected async frontDoorsUsing(
    hostId: string,
    projectId?: number,
  ): Promise<string[]> {
    const rows = await this.hosts.findMany({
      where: {
        frontDoorHostId: { eq: hostId },
        ...(projectId !== undefined ? { projectId: { eq: projectId } } : {}),
      },
      columns: ["slug"],
    });
    return rows.map((row) => `the front door of ${row.slug}`);
  }
}
