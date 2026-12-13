import { MachineUsageRegistry } from "@lore/core/api";
import type { Machine } from "@lore/core/schemas";
import { $inject } from "alepha";
import { CryptoProvider } from "alepha/crypto";
import { $repository } from "alepha/orm";
import { BadRequestError, ConflictError } from "alepha/server";

import { appInstances } from "../entities/appInstances.ts";
import { CloudflareAccountService } from "./CloudflareAccountService.ts";
import { CloudflareTunnelApi } from "./CloudflareTunnelApi.ts";
import { FrontDoorProber } from "./FrontDoorProber.ts";
import { MachineIngressProber } from "./MachineIngressProber.ts";

type Tree = Record<string, any>;

/**
 * A machine's `cloudflare` ingress (#Q4952, folio #F1595): the tunnel and
 * its DNS, written through the project's Cloudflare Account (#E206). The
 * machine holds only the tunnel token, pushed in its `config.json`; the API
 * token never leaves Lore.
 *
 * The tunnel forwards every hostname to the machine's front-door listener,
 * {@link MachineIngressService.ORIGIN}, which the replicas alone may reach.
 */
export class MachineIngressService {
  /** Bay's front-door listener, on the tunnel network's gateway. */
  static readonly ORIGIN = "http://10.254.254.1:7880";

  protected readonly usage = $inject(MachineUsageRegistry);
  protected readonly accounts = $inject(CloudflareAccountService);
  protected readonly api = $inject(CloudflareTunnelApi);
  protected readonly prober = $inject(MachineIngressProber);
  protected readonly crypto = $inject(CryptoProvider);
  protected readonly instances = $repository(appInstances);

  constructor() {
    this.usage.registerIngressProvisioner((machine, accountId) =>
      this.provision(machine, accountId),
    );
  }

  /**
   * The machine's tunnel: the one Lore made before when the config names
   * it, else a new one. Its routes are written, and its token answered.
   */
  async provision(
    machine: Machine,
    accountId: string,
  ): Promise<{ tunnelId: string; tunnelToken: string }> {
    const account = await this.accounts.ingressCredential(
      machine.projectId,
      accountId,
    );
    const known = this.tunnelIdOf(machine);
    const tunnelId =
      known ??
      (
        await this.api.createTunnel(
          account.apiToken,
          account.cloudflareAccountId,
          `bay-${machine.slug}-${this.crypto.randomUUID().slice(0, 8)}`,
        )
      ).id;
    const tunnelToken = await this.api.tunnelToken(
      account.apiToken,
      account.cloudflareAccountId,
      tunnelId,
    );
    await this.api.putIngress(
      account.apiToken,
      account.cloudflareAccountId,
      tunnelId,
      this.rulesFor(await this.domainsOf(machine)),
    );
    return { tunnelId, tunnelToken };
  }

  /**
   * Routes a hostname of an app on the machine through its tunnel, then
   * points DNS at it: first proven through a throwaway probe name the
   * tunnel forwards with the real Host, so DNS moves only once an app
   * answers through the tunnel. Only a name with no A, AAAA or CNAME gets
   * its CNAME here: moving an existing record, with a way back, is the
   * host front door's (`host_front_door_adopt`) until #E207.
   */
  async adopt(machine: Machine, hostname: string): Promise<void> {
    const name = hostname.trim().toLowerCase();
    const { accountId, tunnelId } = this.cloudflareOf(machine);
    const account = await this.accounts.ingressCredential(
      machine.projectId,
      accountId,
    );
    const desired = await this.domainsOf(machine);
    if (!desired.includes(name)) {
      throw new BadRequestError(
        `${name} is not a domain of an app on ${machine.slug}`,
      );
    }
    const zone = await this.api.zoneOf(
      account.apiToken,
      account.cloudflareAccountId,
      name,
    );
    if (!zone) {
      throw new BadRequestError(
        `${name} is in no zone of this Cloudflare account`,
      );
    }
    const existing = await this.api.dnsRecords(account.apiToken, zone.id, name);
    const target = `${tunnelId}.cfargotunnel.com`;
    if (existing.some((r) => r.type === "CNAME" && r.content === target)) {
      return;
    }
    if (existing.some((r) => ["A", "AAAA", "CNAME"].includes(r.type))) {
      throw new ConflictError(
        `${name} already has a DNS record: Lore leaves it where it points`,
      );
    }

    const probe = `lore-probe-${this.crypto.randomUUID().slice(0, 8)}.${zone.name}`;
    const rules = this.rulesFor(desired);
    await this.api.putIngress(
      account.apiToken,
      account.cloudflareAccountId,
      tunnelId,
      [
        ...rules,
        {
          hostname: probe,
          service: MachineIngressService.ORIGIN,
          httpHostHeader: name,
        },
      ],
    );
    let probeRecord: { id: string } | undefined;
    let reached = { status: 0, viaBay: false };
    try {
      probeRecord = await this.api.createDnsRecord(account.apiToken, zone.id, {
        type: "CNAME",
        name: probe,
        content: target,
        proxied: true,
        comment: `lore machine ${machine.slug}, ingress probe`,
      });
      reached = await this.prober.reach(`https://${probe}/`);
    } finally {
      if (probeRecord) {
        await this.api.deleteDnsRecord(
          account.apiToken,
          zone.id,
          probeRecord.id,
        );
      }
      await this.api.putIngress(
        account.apiToken,
        account.cloudflareAccountId,
        tunnelId,
        rules,
      );
    }
    if (!FrontDoorProber.answered(reached)) {
      throw new ConflictError(
        `${name} does not answer through the tunnel of ${machine.slug} yet (${FrontDoorProber.describe(reached)}): its DNS was not touched`,
      );
    }
    await this.api.createDnsRecord(account.apiToken, zone.id, {
      type: "CNAME",
      name,
      content: target,
      proxied: true,
      comment: `lore machine ${machine.slug}`,
    });
  }

  /** Every hostname the machine's app instances answer on, sorted. */
  async domainsOf(machine: Machine): Promise<string[]> {
    const rows = await this.instances.findMany({
      where: { machineId: { eq: machine.id } },
      columns: ["domains"],
    });
    return [
      ...new Set(
        rows.flatMap((row) => (row.domains ?? []).map((d) => d.toLowerCase())),
      ),
    ].sort();
  }

  rulesFor(domains: string[]) {
    return domains.map((hostname) => ({
      hostname,
      service: MachineIngressService.ORIGIN,
    }));
  }

  protected tunnelIdOf(machine: Machine): string | undefined {
    const id = (machine.config as Tree | undefined)?.apps?.ingress?.cloudflare
      ?.tunnelId;
    return typeof id === "string" && id ? id : undefined;
  }

  protected cloudflareOf(machine: Machine): {
    accountId: string;
    tunnelId: string;
  } {
    const cloudflare = (machine.config as Tree | undefined)?.apps?.ingress
      ?.cloudflare;
    const tunnelId = this.tunnelIdOf(machine);
    if (
      (machine.config as Tree | undefined)?.apps?.ingress?.mode !==
        "cloudflare" ||
      typeof cloudflare?.accountId !== "string" ||
      !tunnelId
    ) {
      throw new BadRequestError(
        `${machine.slug} has no cloudflare ingress through an Account: lore machine ingress set ${machine.slug} --mode cloudflare --account <id>`,
      );
    }
    return { accountId: cloudflare.accountId, tunnelId };
  }
}
