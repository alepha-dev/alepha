import { HostInventoryService } from "@lore/core/api";
import { type Host, hosts } from "@lore/core/schemas";
import { $hook, $inject } from "alepha";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";
import { BadRequestError, ConflictError } from "alepha/server";

import { frontDoorDnsRecords } from "../entities/frontDoorDnsRecords.ts";
import {
  CloudflareApiError,
  CloudflareTunnelApi,
} from "./CloudflareTunnelApi.ts";
import {
  type FrontDoorAccount,
  HostFrontDoorService,
} from "./HostFrontDoorService.ts";

/**
 * Keeps Cloudflare in step with what Lore intends a front-door host to serve
 * (#E200, #Q4860): the tunnel's ingress, and the DNS records Lore owns.
 *
 * **From Lore's intent, never from the machine's inventory.** The ingress is
 * {@link HostFrontDoorService.desiredDomains}: a Bay that reports a partial
 * inventory (a reinstall, a lost state file) must never rewrite it to the 404
 * catch-all and take every site down. A domain only Bay serves gets no rule.
 *
 * **One write at a time per tunnel.** Calls for one tunnel are chained in
 * this process, and every write is checked after the fact: the domains are
 * read again once the ingress is written, and written again if they moved.
 * The last writer therefore always leaves the latest intent at Cloudflare,
 * even when two isolates (a Worker has many) wrote at once.
 *
 * **DNS only for adopted domains** (#Q4873 adopts one): a proxied CNAME
 * to the tunnel, tracked by its record id in `front_door_dns_records` and
 * commented at Cloudflare. A record Lore does not own is never touched, and
 * no CNAME is written while the machine reports no connected replica.
 */
export class HostFrontDoorSync {
  /**
   * Where `cloudflared` forwards: the front-door listener Bay opens on the
   * gateway of the network only its replicas sit on (#Q4857).
   */
  static readonly ORIGIN = "http://10.254.254.1:7880";

  protected readonly log = $logger();
  protected readonly hosts = $repository(hosts);
  protected readonly records = $repository(frontDoorDnsRecords);
  protected readonly api = $inject(CloudflareTunnelApi);
  protected readonly frontDoors = $inject(HostFrontDoorService);
  protected readonly inventories = $inject(HostInventoryService);

  /** The write in flight per tunnel, in this process. */
  protected readonly chains = new Map<string, Promise<unknown>>();

  /**
   * A deploy that finished on a front-door host may have changed what it
   * serves. Never fails the deploy: a Cloudflare refusal is kept on the
   * host, where the page shows it.
   */
  protected readonly onDeployed = $hook({
    on: "host:command:progressed",
    handler: async ({ command }) => {
      if (
        command.status !== "done" ||
        (command.kind !== "deploy" && command.kind !== "stack-deploy")
      ) {
        return;
      }
      const host = await this.hosts.findById(command.hostId);
      if (host?.frontDoor !== "cloudflare" || !host.tunnelId) {
        return;
      }
      await this.sync(host).catch(() => undefined);
    },
  });

  /**
   * Writes the tunnel's ingress from Lore's intent, then the CNAME of each
   * adopted domain whose record is missing. Serialized per tunnel.
   */
  async sync(host: Host): Promise<{ domains: string[] }> {
    const key = host.tunnelId ?? host.id;
    const previous = this.chains.get(key) ?? Promise.resolve();
    const run = previous
      .catch(() => undefined)
      .then(() => this.syncNow(host.id));
    this.chains.set(key, run);
    try {
      return await run;
    } finally {
      if (this.chains.get(key) === run) {
        this.chains.delete(key);
      }
    }
  }

  /**
   * The ingress rules for a set of domains: each one to the front-door
   * listener, in a stable order (the 404 catch-all is the API's to add).
   */
  rulesFor(domains: string[]) {
    return [...domains]
      .sort()
      .map((hostname) => ({ hostname, service: HostFrontDoorSync.ORIGIN }));
  }

  /**
   * Whether the machine runs the tunnel: it reported front-door support and
   * at least one connected replica, for this tunnel. Until then no CNAME is
   * written, so a domain is never pointed at a tunnel with no connector.
   */
  async connected(host: Host): Promise<boolean> {
    const inventory = await this.inventories.findFor(host.id);
    const frontDoor = inventory?.machine.frontDoor;
    return (
      !!frontDoor?.supported &&
      (!frontDoor.tunnelId || frontDoor.tunnelId === host.tunnelId) &&
      (frontDoor.connections ?? 0) > 0
    );
  }

  /**
   * Writes the CNAME of one domain to the tunnel, owned by Lore: refused
   * while the tunnel has no connected replica, when the domain's zone is
   * not in the account, and when a record Lore does not own holds the name
   * (that one is adopted, #Q4873, or left alone).
   */
  async writeOwnedRecord(
    host: Host,
    account: FrontDoorAccount,
    hostname: string,
  ): Promise<void> {
    if (!(await this.connected(host))) {
      throw new ConflictError(
        `The tunnel of ${host.slug} has no connected replica yet: ${hostname} is pointed at it once the machine runs it`,
      );
    }
    const zone = await this.api.zoneOf(
      account.token,
      account.accountId,
      hostname,
    );
    if (!zone) {
      throw new BadRequestError(
        `${hostname} is in no zone of this Cloudflare account: add its zone to the account, or pick the Cloudflare host whose account holds it`,
      );
    }
    const owned = await this.records.findMany({
      where: { hostId: { eq: host.id } },
    });
    const existing = await this.api.dnsRecords(
      account.token,
      zone.id,
      hostname,
    );
    const foreign = existing.filter(
      (record) => !owned.some((row) => row.recordId === record.id),
    );
    if (foreign.length > 0) {
      throw new ConflictError(
        `${hostname} has a ${foreign[0]!.type} record Lore does not own: adopt the domain to move it to the tunnel`,
      );
    }
    if (existing.length > 0) {
      return;
    }
    const record = await this.api.createDnsRecord(account.token, zone.id, {
      type: "CNAME",
      name: hostname,
      content: `${host.tunnelId}.cfargotunnel.com`,
      proxied: true,
      comment: HostFrontDoorSync.commentFor(host),
    });
    await this.records.create({
      hostId: host.id,
      hostname,
      zoneId: zone.id,
      recordId: record.id,
    });
  }

  /** The comment on a record Lore owns, so a person reading DNS knows. */
  static commentFor(host: Pick<Host, "slug">): string {
    return `managed by Lore, host ${host.slug}`;
  }

  protected async syncNow(hostId: string): Promise<{ domains: string[] }> {
    let host = await this.hosts.getById(hostId);
    const { account, tunnelId } = await this.frontDoors.frontDoorOf(host);
    try {
      let domains = await this.frontDoors.desiredDomains(host);
      // Written, then checked: a deploy that changed the intent while this
      // write was in flight, here or in another isolate, is written too.
      for (let round = 0; round < 3; round++) {
        await this.api.putIngress(
          account.token,
          account.accountId,
          tunnelId,
          this.rulesFor(domains),
        );
        const after = await this.frontDoors.desiredDomains(host);
        if (after.join(",") === domains.join(",")) {
          break;
        }
        domains = after;
      }
      host = await this.hosts.getById(hostId);
      if (await this.connected(host)) {
        const owned = await this.records.findMany({
          where: { hostId: { eq: host.id } },
        });
        for (const hostname of host.frontDoorDomains ?? []) {
          if (
            domains.includes(hostname) &&
            !owned.some((row) => row.hostname === hostname)
          ) {
            await this.writeOwnedRecord(host, account, hostname);
          }
        }
      }
      if (host.frontDoorError) {
        await this.hosts.updateById(host.id, { frontDoorError: null });
      }
      return { domains };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.hosts.updateById(host.id, {
        frontDoorError: message.slice(0, 1024),
      });
      this.log.warn("The front door's sync failed", {
        hostId: host.id,
        message,
      });
      // Cloudflare's refusal, in its own words, as a 400.
      throw error instanceof CloudflareApiError
        ? new BadRequestError(message)
        : error;
    }
  }
}
