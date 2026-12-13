import type { ProjectMachineController } from "@lore/core/api";
import { $inject, AlephaError } from "alepha";
import { CommandError } from "alepha/command";
import { DateTimeProvider } from "alepha/datetime";
import { $client } from "alepha/server/links";

import { LoreClientService } from "./LoreClientService.ts";
import { LoreRefusals } from "./LoreRefusals.ts";
import type { HostProvider } from "./providers/HostProvider.ts";

export interface MachineProvisionPlan {
  provider: HostProvider;
  projectId: number;
  name?: string;
  type: string;
  zone: string;
  timeoutSeconds: number;
}

export interface ProvisionedMachine {
  id: string;
  slug: string;
  provider: string;
  serverId: string;
  type: string;
  zone: string;
  publicIp: string;
  hourlyPrice?: number;
  online: boolean;
}

/**
 * `lore machine provision` (#Q4951): buys a server from a provider, installs
 * the TypeScript Bay on it through cloud-init with a one-time enrolment
 * token, and waits until the machine is online.
 *
 * The order keeps a server from billing unseen: the provider is checked,
 * the machine is created (its token minted), the server is created, and a
 * failure after that terminates the server before deleting the machine.
 * When the terminate fails too, the machine stays and the error names the
 * command that finishes it.
 */
export class LoreMachineProvisioner {
  /** Where a provisioned server fetches Bay's installer. */
  public static readonly INSTALL_URL = "https://alepha.dev/bay/install.sh";

  protected readonly client = $inject(LoreClientService);
  protected readonly dateTime = $inject(DateTimeProvider);

  /** How often the wait reads the machine again; a spec shortens it. */
  public pollMillis = 2_000;

  protected readonly machines = $client<ProjectMachineController>(
    this.client.scope(),
  );

  async provision(
    plan: MachineProvisionPlan,
    print: (line?: string) => void,
  ): Promise<ProvisionedMachine> {
    await plan.provider.check();
    const { items } = await this.machines.listMachines({
      params: { projectId: plan.projectId },
    });
    const taken = new Set(items.filter((it) => it.home).map((it) => it.slug));
    const slug = plan.name ?? (await this.generateName(taken));
    if (taken.has(slug)) {
      throw this.refusal(
        `The project already has a machine named ${slug}: pick another --name, or omit it for a generated one.`,
      );
    }
    const minted = await this.machines.createMachine({
      params: { projectId: plan.projectId },
      body: { slug },
    });

    let server: { serverId: string; publicIp: string } | undefined;
    try {
      const hourlyPrice = await plan.provider.hourlyPrice(plan.type, plan.zone);
      print(
        `Creating a ${plan.type} in ${plan.zone} on ${plan.provider.name} for machine ${slug}...`,
      );
      server = await plan.provider.create({
        name: slug,
        type: plan.type,
        zone: plan.zone,
        tags: ["lore", "bay", slug],
        userData: () => this.cloudInit(minted.enrolmentToken),
      });
      print(
        `Server ${server.serverId} is booting at ${server.publicIp}; waiting for it to enrol (about 3 minutes)...`,
      );
      const online = await this.waitOnline(
        plan.projectId,
        minted.machine.id,
        plan.timeoutSeconds,
      );
      return {
        id: minted.machine.id,
        slug,
        provider: plan.provider.name,
        serverId: server.serverId,
        type: plan.type,
        zone: plan.zone,
        publicIp: server.publicIp,
        ...(hourlyPrice === undefined ? {} : { hourlyPrice }),
        online,
      };
    } catch (error) {
      await this.undo(plan, minted.machine.id, slug, server, error);
      throw error;
    }
  }

  /**
   * The cloud-init a provisioned server runs on first boot: the installer,
   * with the Lore URL and the one-time token and nothing else. Both values
   * are URL-safe text, so the double-quoted YAML string needs no escaping.
   */
  cloudInit(enrolmentToken: string): string {
    const env = [
      `LORE_URL=${this.client.hostname()}`,
      `LORE_TOKEN=${enrolmentToken}`,
    ].join(" ");
    return [
      "#cloud-config",
      "runcmd:",
      `  - [sh, -c, "curl -sSL ${LoreMachineProvisioner.INSTALL_URL} | ${env} sh"]`,
      "",
    ].join("\n");
  }

  protected async waitOnline(
    projectId: number,
    machineId: string,
    timeoutSeconds: number,
  ): Promise<boolean> {
    const deadline = this.dateTime.nowMillis() + timeoutSeconds * 1000;
    for (;;) {
      const machine = await this.machines.getMachine({
        params: { projectId, machine: machineId },
      });
      if (machine.online) return true;
      if (this.dateTime.nowMillis() >= deadline) return false;
      await this.dateTime.wait(this.pollMillis);
    }
  }

  protected async undo(
    plan: MachineProvisionPlan,
    machineId: string,
    slug: string,
    server: { serverId: string } | undefined,
    cause: unknown,
  ): Promise<void> {
    if (server) {
      try {
        await plan.provider.terminate(server.serverId, plan.zone);
      } catch {
        const reason = cause instanceof Error ? cause.message : String(cause);
        throw this.refusal(
          `Provisioning ${slug} failed (${reason}), and terminating its server failed too. The machine is kept so the server stays visible. Finish with:\n  ${plan.provider.terminateCommand(server.serverId, plan.zone)}\n  lore machine delete ${slug} --yes`,
        );
      }
    }
    try {
      await this.machines.deleteMachine({
        params: { projectId: plan.projectId, machine: machineId },
      });
    } catch {
      // The machine is harmless without a server; the original error matters.
    }
  }

  protected refusal(message: string): CommandError {
    return new CommandError(
      { exitCode: LoreRefusals.EXIT_FAILURE },
      { message },
    );
  }
  /**
   * The words a generated name is made of: two adjectives and a noun,
   * `small-skilled-pie`. Short, lowercase, unambiguous when read aloud.
   */
  protected readonly adjectives = [
    "amber",
    "brave",
    "calm",
    "clever",
    "cosy",
    "crisp",
    "eager",
    "fair",
    "gentle",
    "glad",
    "grand",
    "happy",
    "jolly",
    "keen",
    "kind",
    "lively",
    "lucky",
    "mellow",
    "merry",
    "mild",
    "neat",
    "nimble",
    "noble",
    "plain",
    "proud",
    "quick",
    "quiet",
    "rapid",
    "rosy",
    "shy",
    "skilled",
    "sleek",
    "small",
    "smart",
    "snug",
    "solid",
    "steady",
    "sunny",
    "swift",
    "tidy",
    "vivid",
    "warm",
    "wise",
    "witty",
    "young",
    "zesty",
  ];

  protected readonly nouns = [
    "acorn",
    "anchor",
    "badger",
    "beacon",
    "bridge",
    "brook",
    "cactus",
    "canyon",
    "cedar",
    "cloud",
    "comet",
    "cove",
    "delta",
    "dune",
    "falcon",
    "fern",
    "field",
    "fjord",
    "garden",
    "harbor",
    "heron",
    "island",
    "lagoon",
    "lantern",
    "maple",
    "meadow",
    "mesa",
    "orchard",
    "otter",
    "pebble",
    "pie",
    "pine",
    "pond",
    "prairie",
    "quarry",
    "raven",
    "reef",
    "ridge",
    "river",
    "sparrow",
    "summit",
    "thicket",
    "tulip",
    "valley",
    "willow",
    "wren",
  ];

  /**
   * A fresh name the project's machines do not use yet.
   */
  async generateName(taken: Set<string>): Promise<string> {
    for (let attempt = 0; attempt < 20; attempt++) {
      const name = [
        this.pick(this.adjectives),
        this.pick(this.adjectives),
        this.pick(this.nouns),
      ].join("-");
      if (!taken.has(name)) {
        return name;
      }
    }
    throw new AlephaError(
      "Could not find a free generated name; pass --name <slug>.",
    );
  }

  protected pick(words: string[]): string {
    return words[Math.floor(Math.random() * words.length)]!;
  }
}
