import {
  HostCommandTransport,
  HostInventoryService,
  HostService,
} from "@lore/core/api";
import { type Host, hosts } from "@lore/core/schemas";
import { $hook, $inject } from "alepha";
import { CryptoProvider } from "alepha/crypto";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";
import { BadRequestError, ConflictError } from "alepha/server";

import {
  type FrontDoorDnsRecord,
  frontDoorDnsRecords,
} from "../entities/frontDoorDnsRecords.ts";
import {
  CloudflareApiError,
  type CloudflareDnsRecord,
  CloudflareTunnelApi,
} from "./CloudflareTunnelApi.ts";
import { FrontDoorProber, type FrontDoorReach } from "./FrontDoorProber.ts";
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

  /**
   * The record types an adopted name's CNAME replaces, and so the only ones
   * adopt moves and keeps.
   */
  static readonly MOVED_TYPES = ["A", "AAAA", "CNAME"];

  /**
   * The record id of an adopt row written before Lore's CNAME exists:
   * nothing to delete for it.
   */
  static readonly PENDING_RECORD = HostFrontDoorService.PENDING_RECORD;

  protected readonly log = $logger();
  protected readonly hosts = $repository(hosts);
  protected readonly records = $repository(frontDoorDnsRecords);
  protected readonly api = $inject(CloudflareTunnelApi);
  protected readonly frontDoors = $inject(HostFrontDoorService);
  protected readonly inventories = $inject(HostInventoryService);
  protected readonly prober = $inject(FrontDoorProber);
  protected readonly transport = $inject(HostCommandTransport);
  protected readonly service = $inject(HostService);
  protected readonly crypto = $inject(CryptoProvider);

  /**
   * The write in flight per tunnel, in this process.
   */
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
    return this.serialized(host, () => this.syncNow(host.id));
  }

  /**
   * Runs `work` after every write already chained for the host's tunnel.
   */
  protected async serialized<T>(
    host: Host,
    work: () => Promise<T>,
  ): Promise<T> {
    const key = host.tunnelId ?? host.id;
    const previous = this.chains.get(key) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(work);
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

  /**
   * Moves a live domain to the tunnel (#Q4873). In order, and nothing
   * changes until the third step:
   *
   * 1. The domain is one Lore intends the host to serve, the tunnel has a
   *    connected replica, its zone is in the account and the token may edit
   *    DNS there.
   * 2. The origin is probed through the tunnel before DNS moves: a
   *    throwaway proxied name, routed by the ingress to the front-door
   *    listener with the domain as its Host header, must be answered by the
   *    app. Name and rule are removed again either way.
   * 3. What the name has now is recorded (its records, and a Worker custom
   *    domain binding), then replaced by the owned CNAME.
   * 4. The domain must answer through Cloudflare. If it does not, the
   *    recorded state is put back, by Lore, at once.
   *
   * Once adopted, the machine is told: it stops renewing the domain's
   * certificate (#Q4874).
   */
  async adopt(host: Host, hostname: string): Promise<Host> {
    const name = hostname.trim().toLowerCase();
    return this.serialized(host, async () => {
      const current = await this.hosts.getById(host.id);
      const { account, tunnelId } = await this.frontDoors.frontDoorOf(current);
      if ((current.frontDoorDomains ?? []).includes(name)) {
        return current;
      }
      const desired = await this.frontDoors.desiredDomains(current);
      if (!desired.includes(name)) {
        throw new BadRequestError(
          `${name} is not a domain Lore deploys to ${current.slug}: give it to an app or a stack route on this host first`,
        );
      }
      if (!(await this.connected(current))) {
        throw new ConflictError(
          `The tunnel of ${current.slug} has no connected replica: ${name} stays where it is until the machine runs it`,
        );
      }
      try {
        const zone = await this.api.zoneOf(
          account.token,
          account.accountId,
          name,
        );
        if (!zone) {
          throw new BadRequestError(
            `${name} is in no zone of this Cloudflare account: add its zone to the account, or pick the Cloudflare host whose account holds it`,
          );
        }
        if (!(await this.api.canEditDns(account.token, zone.id))) {
          throw new BadRequestError(
            `The token cannot edit DNS in ${zone.name}: add "DNS: Edit" for that zone to it, then adopt again`,
          );
        }

        await this.probeThroughTunnel(current, account, tunnelId, desired, {
          zone,
          hostname: name,
        });

        const existing = await this.api.dnsRecords(
          account.token,
          zone.id,
          name,
        );
        const [worker] = await this.api.workerDomains(
          account.token,
          account.accountId,
          name,
        );
        // Only what a CNAME replaces moves: A, AAAA and CNAME. MX, TXT, CAA
        // and the rest stay where they are, so a domain's mail and its
        // verifications never go with it. A Worker custom domain's record is
        // Cloudflare's: it goes with the binding and comes back with it.
        const plain = existing.filter(
          (record) =>
            HostFrontDoorSync.MOVED_TYPES.includes(record.type) &&
            !this.isWorkerRecord(record, worker),
        );
        const previous = {
          records: plain.map((record) => ({
            type: record.type,
            content: record.content,
            ...(record.proxied !== undefined
              ? { proxied: record.proxied }
              : {}),
            ...(record.ttl !== undefined ? { ttl: record.ttl } : {}),
          })),
          ...(worker
            ? {
                worker: {
                  service: worker.service,
                  ...(worker.environment
                    ? { environment: worker.environment }
                    : {}),
                },
              }
            : {}),
        };

        // What the name had is kept BEFORE anything is removed: a write that
        // fails half way, or an isolate that dies, leaves Lore knowing what
        // to put back (release and teardown walk these rows).
        const row = await this.records.create({
          hostId: current.id,
          hostname: name,
          zoneId: zone.id,
          recordId: HostFrontDoorSync.PENDING_RECORD,
          previous,
        });
        try {
          if (worker) {
            await this.api.deleteWorkerDomain(
              account.token,
              account.accountId,
              worker.id,
            );
          }
          for (const record of plain) {
            await this.api.deleteDnsRecord(account.token, zone.id, record.id);
          }
          const written = await this.api.createDnsRecord(
            account.token,
            zone.id,
            {
              type: "CNAME",
              name,
              content: `${tunnelId}.cfargotunnel.com`,
              proxied: true,
              comment: HostFrontDoorSync.commentFor(current),
            },
          );
          row.recordId = written.id;
          await this.records.updateById(row.id, { recordId: written.id });

          const after = await this.prober.reach(`https://${name}/`);
          if (!FrontDoorProber.answered(after)) {
            throw new ConflictError(
              `${name} did not answer through the tunnel once its DNS moved (${FrontDoorProber.describe(after)}): its previous records were put back`,
            );
          }
        } catch (error) {
          await this.putBack(account, row, error);
          throw error;
        }

        await this.hosts.updateById(current.id, {
          frontDoorDomains: [...(current.frontDoorDomains ?? []), name].sort(),
          frontDoorError: null,
        });
        const adopted = await this.hosts.getById(current.id);
        await this.transport.push(
          adopted,
          this.service.welcomeFrame(adopted, "config"),
        );
        return adopted;
      } catch (error) {
        throw await this.failed(current, error);
      }
    });
  }

  /**
   * The way back (#Q4873): the domain's recorded records and Worker binding
   * put back, Lore's CNAME and its ownership dropped, and the machine told,
   * so its certificate is managed again while public ports are open.
   */
  async release(host: Host, hostname: string): Promise<Host> {
    const name = hostname.trim().toLowerCase();
    return this.serialized(host, async () => {
      const current = await this.hosts.getById(host.id);
      const row = await this.records.findOne({
        where: { hostId: { eq: current.id }, hostname: { eq: name } },
      });
      if (!row) {
        throw new BadRequestError(`${name} is not adopted by ${current.slug}`);
      }
      const { account } = await this.frontDoors.frontDoorOf(current);
      try {
        await this.frontDoors.restore(account, row);
      } catch (error) {
        throw await this.failed(current, error);
      }
      await this.records.deleteById(row.id);
      await this.hosts.updateById(current.id, {
        frontDoorDomains: (current.frontDoorDomains ?? []).filter(
          (domain) => domain !== name,
        ),
      });
      const released = await this.hosts.getById(current.id);
      await this.transport.push(
        released,
        this.service.welcomeFrame(released, "config"),
      );
      return released;
    });
  }

  /**
   * Step 2 of {@link adopt}: a throwaway proxied name in the domain's zone,
   * an ingress rule sending it to the front-door listener with the domain
   * as Host, one request, then both removed, whatever it answered.
   */
  protected async probeThroughTunnel(
    host: Host,
    account: FrontDoorAccount,
    tunnelId: string,
    desired: string[],
    target: { zone: { id: string; name: string }; hostname: string },
  ): Promise<void> {
    const probe = `lore-probe-${this.crypto.randomUUID().slice(0, 8)}.${target.zone.name}`;
    await this.api.putIngress(account.token, account.accountId, tunnelId, [
      ...this.rulesFor(desired),
      {
        hostname: probe,
        service: HostFrontDoorSync.ORIGIN,
        httpHostHeader: target.hostname,
      },
    ]);
    let record: CloudflareDnsRecord | undefined;
    let reached: FrontDoorReach = { status: 0, viaBay: false };
    try {
      record = await this.api.createDnsRecord(account.token, target.zone.id, {
        type: "CNAME",
        name: probe,
        content: `${tunnelId}.cfargotunnel.com`,
        proxied: true,
        comment: `${HostFrontDoorSync.commentFor(host)}, adopt probe`,
      });
      reached = await this.prober.reach(`https://${probe}/`);
    } finally {
      if (record) {
        await this.api.deleteDnsRecord(
          account.token,
          target.zone.id,
          record.id,
        );
      }
      await this.api.putIngress(
        account.token,
        account.accountId,
        tunnelId,
        this.rulesFor(desired),
      );
    }
    if (!FrontDoorProber.answered(reached)) {
      throw new ConflictError(
        `${target.hostname} does not answer through the tunnel yet (${FrontDoorProber.describe(reached)}): its DNS was not touched. Check the app is running on ${host.slug}, then adopt again.`,
      );
    }
  }

  /**
   * An adopt that failed after its row was written: the name gets back what
   * it had and the row goes. When putting back fails too, the row stays, so
   * release or teardown can try again, and the error says so.
   */
  protected async putBack(
    account: FrontDoorAccount,
    row: FrontDoorDnsRecord,
    cause: unknown,
  ): Promise<void> {
    try {
      await this.frontDoors.restore(account, row);
      await this.records.deleteById(row.id);
    } catch (error) {
      const said = error instanceof Error ? error.message : String(error);
      const first = cause instanceof Error ? cause.message : String(cause);
      throw new ConflictError(
        `${first}. Putting back the previous records of ${row.hostname} failed too (${said}): Lore kept them, release the domain to try again`,
      );
    }
  }

  /**
   * The record Cloudflare writes for a Worker custom domain: a proxied
   * AAAA to `100::`, which belongs to the binding.
   */
  protected isWorkerRecord(
    record: CloudflareDnsRecord,
    worker: { id: string } | undefined,
  ): boolean {
    return !!worker && record.type === "AAAA" && record.content === "100::";
  }

  /**
   * Keeps the failure on the host and answers what to throw: Cloudflare's
   * refusal as a 400, anything else as it is.
   */
  protected async failed(host: Host, error: unknown): Promise<unknown> {
    const message = error instanceof Error ? error.message : String(error);
    await this.hosts.updateById(host.id, {
      frontDoorError: message.slice(0, 1024),
    });
    return error instanceof CloudflareApiError
      ? new BadRequestError(message)
      : error;
  }

  /**
   * The comment on a record Lore owns, so a person reading DNS knows.
   */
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
