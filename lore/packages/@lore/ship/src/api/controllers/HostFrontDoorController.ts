import { $ownsProject, HostService } from "@lore/core/api";
import { type Host, hostResourceSchema, hosts } from "@lore/core/schemas";
import { $inject, z } from "alepha";
import { $repository } from "alepha/orm";
import { OwnedResourceProvider } from "alepha/security";
import { $action } from "alepha/server";

import { HostFrontDoorService } from "../services/HostFrontDoorService.ts";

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
  protected readonly owned = $inject(OwnedResourceProvider);

  protected ownsHost = () =>
    $ownsProject({
      repository: () => this.hosts,
      param: "hostId",
      requires: "host:update",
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
      const host = await this.frontDoors.enable(
        this.host(),
        body.cloudflareHostId,
      );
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
