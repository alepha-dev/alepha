import { HostController } from "@lore/core/api";
import { $inject, z } from "alepha";
import { $tool } from "alepha/mcp";
import { BadRequestError, NotFoundError } from "alepha/server";

import { HostFrontDoorController } from "../../api/controllers/HostFrontDoorController.ts";

/**
 * A host's front door, for agents (#E200, #Q4861): the twins of `lore host
 * front-door status|adopt|release|close|reopen|sync`, one tool per verb.
 * Turning it on or off and rotating its secret stay with the CLI and the console: they create or
 * delete a Cloudflare Tunnel, which is a person's decision.
 */
export class FrontDoorTools {
  static readonly hostParams = z.object({
    host: z
      .string()
      .min(1)
      .max(64)
      .describe(
        "The host's slug, among the hosts you can read; acting on it needs host:update in its home project.",
      ),
    home: z
      .string()
      .max(100)
      .optional()
      .describe(
        "The host's home project, by slug or title, when two hosts you can read share the slug.",
      ),
  });

  static readonly domainParams = FrontDoorTools.hostParams.extend({
    domain: z
      .string()
      .min(1)
      .max(253)
      .describe("A domain Lore deploys to the host (shop.example.app)."),
  });

  static readonly frontDoorResult = z.object({
    host: z.string(),
    frontDoor: z.string(),
    tunnelId: z.string().optional(),
    publicListeners: z.string().optional(),
    error: z.string().optional(),
    served: z.array(z.string()),
    adopted: z.array(z.string()),
    unadopted: z.array(z.string()),
    unknown: z.array(z.string()),
    closeProposed: z.boolean(),
    replaced: z
      .array(z.object({ hostname: z.string(), was: z.string() }))
      .describe(
        "What each adopted domain had in DNS before Lore's CNAME: what to put back by hand if Lore is down.",
      ),
  });

  protected readonly hosts = $inject(HostController);
  protected readonly frontDoors = $inject(HostFrontDoorController);

  host_front_door_status = $tool({
    title: "Read a host's front door",
    description:
      "A host's Cloudflare front door: its tunnel, whether its public ports are open, each domain Lore deploys there (`served`), the ones its tunnel adopted, the ones only the machine serves (`unknown`), `closeProposed`, true once every domain is adopted and none is unknown, and `replaced`, what each adopted domain had in DNS before Lore's record. Needs host:read in its home project.",
    annotations: { readOnlyHint: true },
    schema: {
      params: FrontDoorTools.hostParams,
      result: FrontDoorTools.frontDoorResult,
    },
    handler: async ({ params }) => this.describe(await this.named(params)),
  });

  host_front_door_adopt = $tool({
    title: "Adopt a domain into a host's tunnel",
    description:
      "Move a domain Lore deploys to a host behind its tunnel. Lore checks the app answers through the tunnel before touching DNS, records the domain's records and Worker binding, writes its own CNAME, and puts them back by itself if the domain then does not answer. Every refusal is the server's sentence. Needs host:update in the host's home project.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: FrontDoorTools.domainParams,
      result: FrontDoorTools.frontDoorResult,
    },
    handler: async ({ params }) => {
      const host = await this.named(params);
      await this.frontDoors.adoptHostFrontDoorDomain({
        params: { hostId: host.id },
        body: { hostname: params.domain },
      });
      return this.describe(host);
    },
  });

  host_front_door_release = $tool({
    title: "Release a domain from a host's tunnel",
    description:
      "Give an adopted domain back: its recorded DNS records and Worker binding are put back, and Lore's CNAME removed. While the host's public ports are closed, nothing answers for it on the machine. Needs host:update in the host's home project.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: FrontDoorTools.domainParams,
      result: FrontDoorTools.frontDoorResult,
    },
    handler: async ({ params }) => {
      const host = await this.named(params);
      await this.frontDoors.releaseHostFrontDoorDomain({
        params: { hostId: host.id, hostname: params.domain },
      });
      return this.describe(host);
    },
  });

  host_front_door_close = $tool({
    title: "Close a host's public ports",
    description:
      "Close a front-door host's public ports (80 and 443), so it serves through its tunnel only, with no TCP or TLS route and no test hostname. Refused until the machine acknowledged its tunnel token. Needs host:update in the host's home project.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: FrontDoorTools.hostParams,
      result: FrontDoorTools.frontDoorResult,
    },
    handler: async ({ params }) => this.ports(params, "closed"),
  });

  host_front_door_reopen = $tool({
    title: "Reopen a host's public ports",
    description:
      "Open a front-door host's public ports (80 and 443) again. Needs host:update in the host's home project.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: FrontDoorTools.hostParams,
      result: FrontDoorTools.frontDoorResult,
    },
    handler: async ({ params }) => this.ports(params, "open"),
  });

  host_front_door_sync = $tool({
    title: "Sync a host's tunnel",
    description:
      "Write a front-door host's tunnel ingress and Lore's own DNS records again, from what Lore deploys there. Needs host:update in the host's home project.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: FrontDoorTools.hostParams,
      result: FrontDoorTools.frontDoorResult,
    },
    handler: async ({ params }) => {
      const host = await this.named(params);
      await this.frontDoors.syncHostFrontDoor({ params: { hostId: host.id } });
      return this.describe(host);
    },
  });

  protected async ports(
    params: { host: string; home?: string },
    state: "open" | "closed",
  ) {
    const host = await this.named(params);
    await this.frontDoors.setHostPublicListeners({
      params: { hostId: host.id },
      body: { state },
    });
    return this.describe(host);
  }

  protected async describe(host: { id: string; slug: string }) {
    const row = await this.hosts.getHost({ params: { hostId: host.id } });
    const empty = {
      served: [],
      adopted: [],
      unadopted: [],
      unknown: [],
      closeProposed: false,
      replaced: [],
    };
    const status =
      row.frontDoor === "cloudflare"
        ? await this.frontDoors.getHostFrontDoor({
            params: { hostId: host.id },
          })
        : empty;
    return {
      host: row.slug,
      frontDoor: row.frontDoor ?? "none",
      ...(row.tunnelId ? { tunnelId: row.tunnelId } : {}),
      ...(row.publicListeners ? { publicListeners: row.publicListeners } : {}),
      ...(row.frontDoorError ? { error: row.frontDoorError } : {}),
      ...status,
    };
  }

  /**
   * The one host a slug names among those the caller can read.
   */
  protected async named(params: { host: string; home?: string }) {
    const { items } = await this.hosts.listMyHosts({});
    const home = params.home?.toLowerCase();
    const candidates = items.filter(
      (item) =>
        item.slug === params.host &&
        (!home ||
          item.project?.slug?.toLowerCase() === home ||
          item.project?.title.toLowerCase() === home),
    );
    if (candidates.length === 0) {
      throw new NotFoundError(`No host named ${params.host} that you can read`);
    }
    if (candidates.length > 1) {
      throw new BadRequestError(
        `Several hosts are named ${params.host}, in ${candidates
          .map((item) => item.project?.slug ?? item.project?.title ?? "?")
          .join(", ")}. Pass home.`,
      );
    }
    return candidates[0]!;
  }
}
