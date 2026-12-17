import { $ownsProject } from "@lore/core/api";
import { $inject, z } from "alepha";
import { $repository } from "alepha/orm";
import { OwnedResourceProvider } from "alepha/security";
import { $action, $route } from "alepha/server";

import { type Monitor, monitors } from "../entities/monitors.ts";
import { UptimePushService } from "../services/UptimePushService.ts";

export class UptimePushController {
  protected readonly monitors = $repository(monitors);
  protected readonly pushes = $inject(UptimePushService);
  protected readonly owned = $inject(OwnedResourceProvider);

  public readonly receiveUptimePush = $route({
    method: "GET",
    path: "/uptime/push/:token",
    rules: {
      "security.open-write": {
        enabled: false,
        reason:
          "Authenticated by per-monitor high-entropy push token in the path",
      },
    },
    schema: { params: z.object({ token: z.string().max(256) }) },
    handler: async ({ params, reply }) => {
      reply.setHeader("cache-control", "no-store");
      await this.pushes.accept(params.token);
      reply.status = 204;
    },
  });

  public readonly rotateMonitorPushToken = $action({
    method: "POST",
    path: "/monitors/:monitorId/push-token",
    use: [
      $ownsProject({
        repository: () => this.monitors,
        param: "monitorId",
        requires: "app:manage",
        capability: { key: "ship", option: "uptime" },
      }),
    ],
    schema: {
      params: z.object({ monitorId: z.uuid() }),
      response: z.object({ token: z.string() }),
    },
    handler: async () => ({
      token: await this.pushes.rotate(this.owned.get<Monitor>()),
    }),
  });
}
