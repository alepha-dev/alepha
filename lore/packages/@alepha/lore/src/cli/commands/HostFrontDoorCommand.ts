import type { HostController } from "@lore/core/api";
import type { HostFrontDoorController } from "@lore/ship/api";
import { $inject, AlephaError, z } from "alepha";
import { $command, ConsoleInputProvider, UsageError } from "alepha/command";
import { $client } from "alepha/server/links";

import { LoreClientService } from "../services/LoreClientService.ts";
import { LoreHostResolver } from "../services/LoreHostResolver.ts";
import { LoreOutput } from "../services/LoreOutput.ts";
import { LoreProjectResolver } from "../services/LoreProjectResolver.ts";
import {
  type LoreRefusalContext,
  LoreRefusals,
} from "../services/LoreRefusals.ts";

/**
 * `lore host front-door` (#E200, #Q4861): a host served through a Cloudflare
 * Tunnel, from a shell. `status` reads it, `on` and `off` turn it on with the
 * Cloudflare host whose token it uses and off again, `adopt` and `release`
 * move one live domain to the tunnel and back, `close` and `reopen` the
 * machine's public ports, `rotate` the tunnel's secret, and `sync` writes
 * the ingress and DNS again. Every verb but `status` acts on a host the
 * project is the home of.
 */
export class HostFrontDoorCommand {
  protected readonly client = $inject(LoreClientService);
  protected readonly projects = $inject(LoreProjectResolver);
  protected readonly refusals = $inject(LoreRefusals);
  protected readonly render = $inject(LoreOutput);
  protected readonly owned = $inject(LoreHostResolver);
  protected readonly input = $inject(ConsoleInputProvider);
  protected readonly hosts = $client<HostController>(this.client.scope());
  protected readonly api = $client<HostFrontDoorController>(
    this.client.scope(),
  );

  protected readonly projectFlag = z
    .text({
      aliases: ["p"],
      description:
        "Project id or slug (defaults to the one linked in .lore/project.json)",
    })
    .optional();

  protected readonly hostArg = z.text({
    title: "host",
    description: "The host's slug, among the hosts the project is the home of",
  });

  protected readonly domainArg = z.text({
    title: "domain",
    description: "A domain Lore deploys to the host (shop.example.app)",
  });

  public readonly status = $command({
    name: "status",
    description:
      "Show a host's front door: the tunnel as the machine reports it, its public ports, and each domain Lore deploys there, adopted or not",
    args: this.hostArg,
    flags: z.object({ project: this.projectFlag, ...LoreOutput.FLAGS }),
    handler: async ({ args, flags, print }) => {
      await this.onHost(args, flags.project, async (host) => {
        const lines = await this.describe(host.id);
        if (flags.output === "json") {
          this.render.json(print, lines.json);
          return;
        }
        for (const line of lines.text) print(line);
      });
    },
  });

  public readonly on = $command({
    name: "on",
    description:
      "Turn a host's front door on: Lore creates its Cloudflare Tunnel with the token of a Cloudflare host and hands the machine its token",
    args: this.hostArg,
    flags: z.object({
      project: this.projectFlag,
      cloudflare: z.text({
        description:
          "The Cloudflare host whose token creates the tunnel, by slug, among the hosts you can read",
      }),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      await this.onHost(args, flags.project, async (host) => {
        const cloudflare = await this.owned.readable(flags.cloudflare);
        if (cloudflare.type !== "cloudflare") {
          throw new UsageError(
            `${flags.cloudflare} is a ${cloudflare.type} host, not a Cloudflare one.`,
          );
        }
        const updated = await this.api.enableHostFrontDoor({
          params: { hostId: host.id },
          body: { cloudflareHostId: cloudflare.id },
        });
        this.render.written(
          print,
          flags.output,
          updated,
          `The front door of ${updated.slug} is on: tunnel ${updated.tunnelId}. Its public ports stay open until you close them.`,
        );
      });
    },
  });

  public readonly off = $command({
    name: "off",
    description:
      "Turn a host's front door off: the DNS records Lore wrote are put back as they were, the tunnel is deleted, and the machine opens its public ports",
    args: this.hostArg,
    flags: z.object({
      project: this.projectFlag,
      yes: z.boolean().describe("Do not ask for confirmation (CI)").optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print, ask }) => {
      await this.onHost(args, flags.project, async (host) => {
        await this.confirm(
          ask,
          flags.yes,
          `Turn the front door of ${host.slug} off? Its adopted domains get their previous DNS records back and its tunnel is deleted.`,
        );
        const updated = await this.api.disableHostFrontDoor({
          params: { hostId: host.id },
        });
        this.render.written(
          print,
          flags.output,
          updated,
          `The front door of ${updated.slug} is off.`,
        );
      });
    },
  });

  public readonly adopt = $command({
    name: "adopt",
    description:
      "Move a live domain to the host's tunnel: Lore checks the app answers through the tunnel first, records the domain's DNS records and Worker binding, writes its own CNAME, and puts them back by itself if the domain then does not answer",
    args: z.tuple([this.hostArg, this.domainArg]),
    flags: z.object({ project: this.projectFlag, ...LoreOutput.FLAGS }),
    handler: async ({ args, flags, print }) => {
      const [slug, domain] = args;
      await this.onHost(slug, flags.project, async (host) => {
        const updated = await this.api.adoptHostFrontDoorDomain({
          params: { hostId: host.id },
          body: { hostname: domain },
        });
        this.render.written(
          print,
          flags.output,
          updated,
          `${domain} is served through the tunnel of ${updated.slug}. lore host front-door release ${updated.slug} ${domain} puts its previous DNS back.`,
        );
      });
    },
  });

  public readonly release = $command({
    name: "release",
    description:
      "Give an adopted domain back: its recorded DNS records and Worker binding are put back, and Lore's CNAME removed",
    args: z.tuple([this.hostArg, this.domainArg]),
    flags: z.object({
      project: this.projectFlag,
      yes: z.boolean().describe("Do not ask for confirmation (CI)").optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print, ask }) => {
      const [slug, domain] = args;
      await this.onHost(slug, flags.project, async (host) => {
        await this.confirm(
          ask,
          flags.yes,
          `Release ${domain} from the tunnel of ${host.slug}? Its previous DNS records come back; if the public ports are closed, nothing answers for it on the machine.`,
        );
        const updated = await this.api.releaseHostFrontDoorDomain({
          params: { hostId: host.id, hostname: domain },
        });
        this.render.written(
          print,
          flags.output,
          updated,
          `${domain} has its previous DNS records back.`,
        );
      });
    },
  });

  public readonly close = $command({
    name: "close",
    description:
      "Close the host's public ports (80 and 443): it then serves through its tunnel only, with no TCP or TLS route and no test hostname",
    args: this.hostArg,
    flags: z.object({
      project: this.projectFlag,
      yes: z.boolean().describe("Do not ask for confirmation (CI)").optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print, ask }) => {
      await this.onHost(args, flags.project, async (host) => {
        await this.confirm(
          ask,
          flags.yes,
          `Close the public ports of ${host.slug}? Only the domains adopted by its tunnel stay reachable.`,
        );
        const updated = await this.api.setHostPublicListeners({
          params: { hostId: host.id },
          body: { state: "closed" },
        });
        this.render.written(
          print,
          flags.output,
          updated,
          `The public ports of ${updated.slug} are closed.`,
        );
      });
    },
  });

  public readonly reopen = $command({
    name: "reopen",
    description: "Open the host's public ports (80 and 443) again",
    args: this.hostArg,
    flags: z.object({ project: this.projectFlag, ...LoreOutput.FLAGS }),
    handler: async ({ args, flags, print }) => {
      await this.onHost(args, flags.project, async (host) => {
        const updated = await this.api.setHostPublicListeners({
          params: { hostId: host.id },
          body: { state: "open" },
        });
        this.render.written(
          print,
          flags.output,
          updated,
          `The public ports of ${updated.slug} are open.`,
        );
      });
    },
  });

  public readonly rotate = $command({
    name: "rotate",
    description:
      "Give the host's tunnel a new secret: the machine gets the new token, and the old connectors are cut once it has it",
    args: this.hostArg,
    flags: z.object({
      project: this.projectFlag,
      yes: z.boolean().describe("Do not ask for confirmation (CI)").optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print, ask }) => {
      await this.onHost(args, flags.project, async (host) => {
        await this.confirm(
          ask,
          flags.yes,
          `Rotate the tunnel secret of ${host.slug}?`,
        );
        const updated = await this.api.rotateHostFrontDoor({
          params: { hostId: host.id },
        });
        this.render.written(
          print,
          flags.output,
          updated,
          `The tunnel of ${updated.slug} has a new secret; its old connectors are cut once the machine acknowledges it.`,
        );
      });
    },
  });

  public readonly sync = $command({
    name: "sync",
    description:
      "Write the host's tunnel ingress and owned DNS records again from what Lore deploys there",
    args: this.hostArg,
    flags: z.object({ project: this.projectFlag, ...LoreOutput.FLAGS }),
    handler: async ({ args, flags, print }) => {
      await this.onHost(args, flags.project, async (host) => {
        const result = await this.api.syncHostFrontDoor({
          params: { hostId: host.id },
        });
        this.render.written(
          print,
          flags.output,
          result,
          result.domains.length
            ? `The tunnel of ${host.slug} routes ${result.domains.join(", ")}.`
            : `The tunnel of ${host.slug} routes no domain: Lore deploys none there.`,
        );
      });
    },
  });

  public readonly frontDoor = $command({
    name: "front-door",
    description:
      "A host served through a Cloudflare Tunnel: show it, turn it on or off, adopt or release a domain, close or reopen the public ports, rotate the tunnel's secret, sync it",
    children: [
      this.status,
      this.on,
      this.off,
      this.adopt,
      this.release,
      this.close,
      this.reopen,
      this.rotate,
      this.sync,
    ],
    handler: async ({ help }) => {
      help();
    },
  });

  /**
   * The front door of one host, as `status` prints it, and as `lore host
   * get` adds it.
   */
  async describe(hostId: string): Promise<{ text: string[]; json: unknown }> {
    const [host, inventory] = await Promise.all([
      this.hosts.getHost({ params: { hostId } }),
      this.hosts.getHostInventory({ params: { hostId } }),
    ]);
    if (host.frontDoor !== "cloudflare") {
      return {
        text: [`Front door: none`],
        json: { frontDoor: "none" },
      };
    }
    const status = await this.api.getHostFrontDoor({ params: { hostId } });
    const tunnel = inventory.inventory?.machine.frontDoor;
    const connected = (tunnel?.connections ?? 0) > 0;
    const text = [
      `Front door: cloudflare, tunnel ${host.tunnelId ?? "-"}`,
      `  replicas ${tunnel?.replicasReady ?? 0}/${tunnel?.replicas ?? 0} ready, ${tunnel?.connections ?? 0} connections${host.tunnelTokenAckAt ? "" : ", token not acknowledged yet"}${tunnel?.lastError ? `, last error: ${tunnel.lastError}` : ""}`,
      `  public ports ${host.publicListeners === "closed" ? "closed" : "open (still exposed)"}${status.closeProposed ? ", ready to close" : ""}`,
      ...(host.frontDoorError ? [`  error: ${host.frontDoorError}`] : []),
      ...status.served.map((domain) => {
        const was = status.replaced.find((row) => row.hostname === domain);
        return `  ${domain}  ${status.adopted.includes(domain) ? "adopted" : connected ? "not adopted" : "waiting for the tunnel"}${was ? ` (before: ${was.was})` : ""}`;
      }),
      ...status.unknown.map(
        (domain) => `  ${domain}  unknown to Lore (only the machine serves it)`,
      ),
    ];
    return {
      text,
      json: {
        frontDoor: "cloudflare",
        tunnelId: host.tunnelId,
        tunnel: tunnel ?? null,
        publicListeners: host.publicListeners,
        error: host.frontDoorError ?? null,
        ...status,
      },
    };
  }

  /**
   * Resolves the host the project is the home of, under the refusal guard.
   */
  protected async onHost(
    slug: string,
    projectFlag: string | undefined,
    work: (host: { id: string; slug: string }) => Promise<void>,
  ): Promise<void> {
    const context: LoreRefusalContext = {};
    await this.refusals.guard(context, async () => {
      const { project, projectId } = await this.projects.named(
        projectFlag,
        context,
      );
      await work(await this.owned.managed(slug, projectId, project));
    });
  }

  protected async confirm(
    ask: { confirm: (question: string) => Promise<boolean> },
    yes: boolean | undefined,
    question: string,
  ): Promise<void> {
    if (yes) {
      return;
    }
    if (!this.input.isTTY()) {
      throw new UsageError(
        "This needs a confirmation, and there is no terminal to ask on. Pass --yes.",
      );
    }
    if (!(await ask.confirm(question))) {
      throw new AlephaError("Not confirmed; nothing was changed.");
    }
  }
}
