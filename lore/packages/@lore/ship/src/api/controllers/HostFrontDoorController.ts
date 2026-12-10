import { $ownsProject, HostService } from "@lore/core/api";
import { type Host, hostResourceSchema, hosts } from "@lore/core/schemas";
import { $inject, z } from "alepha";
import { $repository } from "alepha/orm";
import { OwnedResourceProvider } from "alepha/security";
import { $action } from "alepha/server";

import { HostFrontDoorService } from "../services/HostFrontDoorService.ts";
import { HostFrontDoorSync } from "../services/HostFrontDoorSync.ts";

/**
 * A host's front door (#E200, #Q4859): turned on in a Cloudflare host's
 * account, turned off, and its tunnel secret rotated. `host:update` on the
 * host's home project, like every other change to a host.
 *
 * Each answers the host as `getHost` does: the front door's mode, tunnel id
 * and last error ride it, never a token.
 */
export class HostFrontDoorController {
  protected readonly hosts = $repository(hosts);
  protected readonly service = $inject(HostService);
  protected readonly frontDoors = $inject(HostFrontDoorService);
  protected readonly syncer = $inject(HostFrontDoorSync);
  protected readonly owned = $inject(OwnedResourceProvider);

  protected ownsHost = () =>
    $ownsProject({
      repository: () => this.hosts,
      param: "hostId",
      requires: "host:update",
    });

  protected readsHost = () =>
    $ownsProject({
      repository: () => this.hosts,
      param: "hostId",
      requires: "host:read",
    });

  protected host(): Host {
    return this.owned.get<Host>();
  }

  enableHostFrontDoor = $action({
    use: [this.ownsHost()],
    method: "POST",
    path: "/hosts/:hostId/front-door",
    description:
      "Turn a Bay host's front door on: Lore creates a Cloudflare Tunnel in the account of the Cloudflare host named, and the machine runs it. Refused unless the machine reports it can run one.",
    schema: {
      params: z.object({ hostId: z.uuid() }),
      body: z.object({ cloudflareHostId: z.uuid() }),
      response: hostResourceSchema,
    },
    handler: async ({ body, user }) => {
      const enabled = await this.frontDoors.enable(
        this.host(),
        body.cloudflareHostId,
      );
      // The ingress gets the host's domains at once. A refusal here is kept
      // on the host and leaves the front door on: the tunnel exists.
      await this.syncer.sync(enabled).catch(() => undefined);
      // After the sync, which clears the host's error: a token that may not
      // create the alert leaves its refusal shown.
      await this.frontDoors.ensureHealthAlert(enabled);
      const host = await this.hosts.getById(enabled.id);
      return (await this.service.present([host], user!))[0]!;
    },
  });

  disableHostFrontDoor = $action({
    use: [this.ownsHost()],
    method: "DELETE",
    path: "/hosts/:hostId/front-door",
    description:
      "Turn a host's front door off: the machine stops its tunnel, the DNS records Lore wrote are removed (an adopted domain's previous record written back), then the tunnel.",
    schema: {
      params: z.object({ hostId: z.uuid() }),
      response: hostResourceSchema,
    },
    handler: async ({ user }) => {
      const host = await this.frontDoors.disable(this.host());
      return (await this.service.present([host], user!))[0]!;
    },
  });

  getHostFrontDoor = $action({
    use: [this.readsHost()],
    method: "GET",
    path: "/hosts/:hostId/front-door",
    description:
      "The domains Lore intends a host to serve, which of them its front door adopted, the ones the machine serves that Lore does not hold, whether Lore proposes closing its public ports (it does once every domain is adopted and none is unknown), and what each adopted domain had in DNS before Lore's record.",
    schema: {
      params: z.object({ hostId: z.uuid() }),
      response: z.object({
        served: z.array(z.string()),
        adopted: z.array(z.string()),
        unadopted: z.array(z.string()),
        unknown: z.array(z.string()),
        closeProposed: z.boolean(),
        replaced: z.array(z.object({ hostname: z.string(), was: z.string() })),
      }),
    },
    handler: async () => this.frontDoors.status(this.host()),
  });

  setHostPublicListeners = $action({
    use: [this.ownsHost()],
    method: "PUT",
    path: "/hosts/:hostId/front-door/public-listeners",
    description:
      "Close or reopen a front-door host's public ports. Closed, the host serves HTTP through its tunnel only: no certificate, nothing on 80 or 443, no test hostname and no raw TCP port.",
    schema: {
      params: z.object({ hostId: z.uuid() }),
      body: z.object({ state: z.enum(["open", "closed"]) }),
      response: hostResourceSchema,
    },
    handler: async ({ body, user }) => {
      const host = await this.frontDoors.setPublicListeners(
        this.host(),
        body.state,
      );
      return (await this.service.present([host], user!))[0]!;
    },
  });

  syncHostFrontDoor = $action({
    use: [this.ownsHost()],
    method: "POST",
    path: "/hosts/:hostId/front-door/sync",
    description:
      "Write the host's tunnel ingress again from the domains Lore intends it to serve, and the DNS record of each adopted domain that is missing one. Runs by itself after every deploy.",
    schema: {
      params: z.object({ hostId: z.uuid() }),
      response: z.object({ domains: z.array(z.string()) }),
    },
    handler: async () => this.syncer.sync(this.host()),
  });

  adoptHostFrontDoorDomain = $action({
    use: [this.ownsHost()],
    method: "POST",
    path: "/hosts/:hostId/front-door/domains",
    description:
      "Move a live domain to the host's tunnel: Lore probes the app through the tunnel first, records the domain's DNS records and Worker binding, writes its own CNAME, and puts the recorded state back by itself if the domain then does not answer.",
    schema: {
      params: z.object({ hostId: z.uuid() }),
      body: z.object({ hostname: z.string().min(1).max(253) }),
      response: hostResourceSchema,
    },
    handler: async ({ body, user }) => {
      const host = await this.syncer.adopt(this.host(), body.hostname);
      return (await this.service.present([host], user!))[0]!;
    },
  });

  releaseHostFrontDoorDomain = $action({
    use: [this.ownsHost()],
    method: "DELETE",
    path: "/hosts/:hostId/front-door/domains/:hostname",
    description:
      "Give an adopted domain back: its recorded DNS records and Worker binding are put back, and Lore's CNAME removed.",
    schema: {
      params: z.object({
        hostId: z.uuid(),
        hostname: z.string().min(1).max(253),
      }),
      response: hostResourceSchema,
    },
    handler: async ({ params, user }) => {
      const host = await this.syncer.release(this.host(), params.hostname);
      return (await this.service.present([host], user!))[0]!;
    },
  });

  rotateHostFrontDoor = $action({
    use: [this.ownsHost()],
    method: "POST",
    path: "/hosts/:hostId/front-door/rotate",
    description:
      "Give the host's tunnel a new secret: the machine restarts its replicas on the new token one at a time, then Lore cuts the connections still on the old one.",
    schema: {
      params: z.object({ hostId: z.uuid() }),
      response: hostResourceSchema,
    },
    handler: async ({ user }) => {
      const host = await this.frontDoors.rotate(this.host());
      return (await this.service.present([host], user!))[0]!;
    },
  });
}
