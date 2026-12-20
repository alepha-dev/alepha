import { $ownsProject } from "@lore/core/api";
import { $inject, Alepha, z } from "alepha";
import { $action, okSchema } from "alepha/server";

import {
  botBodySchema,
  botResourceSchema,
} from "../schemas/botResourceSchema.ts";
import { BotService } from "../services/BotService.ts";
import { ChatBuckets } from "../services/ChatBuckets.ts";

/**
 * A project's bots (#E170, #Q4196). They are not Chat's (#Q5697): reading
 * them is `project:read`, a pre-prompt included, whether or not Chat is on;
 * creating, editing and deleting is `bot:manage`. Mentioning one in a room
 * is a message, `chat:write`.
 *
 * A built-in (#E240) is addressed by its handle (`/bots/lore`): editing one
 * stores the project's override, `resetBot` deletes it, and it is never
 * deleted.
 */
export class BotController {
  protected readonly service = $inject(BotService);
  protected readonly alepha = $inject(Alepha);

  protected ownsProject = (requires: string) =>
    $ownsProject({ requires, param: "projectId" });

  protected readonly botParams = z.object({
    projectId: z.integer(),
    /**
     * A project bot's uuid, or a built-in's handle (`lore`, `job`, ...).
     */
    botId: z.union([z.uuid(), z.text({ maxLength: 32 })]),
  });

  listBots = $action({
    method: "GET",
    path: "/projects/:projectId/bots",
    use: [this.ownsProject("project:read")],
    description:
      "The project's bots: the built-ins first (`lore` when AI is on for this Lore, `job` and the other job-mode bots when the project has their capability, each with its `mode`, `icon` and whether the project `overridden` it), then the project's own. `enabled` is false with AI off: the bots are listed, and none answers a mention. `tools` is every tool name a bot may declare.",
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: z.object({
        items: z.array(botResourceSchema),
        /**
         * Whether a mention starts a run here: AI is on.
         */
        enabled: z.boolean(),
        /**
         * Every tool name a bot may declare as its own (#Q4430).
         */
        tools: z.array(z.text()),
      }),
    },
    handler: async ({ params }) => ({
      items: await this.service.list(params.projectId),
      enabled: await this.service.enabled(params.projectId),
      tools: this.service.toolNames(),
    }),
  });

  /**
   * Whether the project can run bots (#Q5262): a machine, its own or lent,
   * and an agent account. The Bots tab under Settings > Members shows only
   * then.
   */
  getBotsAvailability = $action({
    method: "GET",
    path: "/projects/:projectId/bots/availability",
    use: [this.ownsProject("project:read")],
    description:
      "Whether the project can run bots: it holds or borrows a machine and has an agent account.",
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: z.object({ available: z.boolean() }),
    },
    handler: async ({ params }) => ({
      available: await this.service.available(params.projectId),
    }),
  });

  getBot = $action({
    method: "GET",
    path: "/projects/:projectId/bots/:botId",
    use: [this.ownsProject("project:read")],
    description:
      "One of the project's bots, by uuid or, for a built-in, by handle, its pre-prompt included.",
    schema: {
      params: this.botParams,
      response: botResourceSchema,
    },
    handler: async ({ params }) =>
      this.service.get(params.projectId, params.botId),
  });

  createBot = $action({
    method: "POST",
    path: "/projects/:projectId/bots",
    use: [this.ownsProject("bot:manage")],
    description:
      "Create a bot: a `handle` a message mentions (2 to 32 lowercase letters, digits or dashes, not `lore`, not a member's), a `name`, a `prePrompt` (its persona and playbook), an optional `model`, optional `tools` (the names of the tools it uses, from `tools` in the bot list: a run then sends those definitions alone; none means every tool the member may be offered) and an optional `avatar`, an image uploaded to the `chat-agent-avatars` bucket.",
    schema: {
      params: z.object({ projectId: z.integer() }),
      body: botBodySchema,
      response: botResourceSchema,
    },
    handler: async ({ params, body, user }) =>
      this.service.create(params.projectId, user!, body),
  });

  updateBot = $action({
    method: "PATCH",
    path: "/projects/:projectId/bots/:botId",
    use: [this.ownsProject("bot:manage")],
    description:
      "Edit a bot: only the fields given change; `avatar` or `model` set to null is removed, and an empty `tools` goes back to every tool the member may be offered. A built-in, named by its handle, keeps its handle, name and icon: the first edit stores the project's override of its host, agent account, model, playbook and tools, which `resetBot` deletes.",
    schema: {
      params: this.botParams,
      body: botBodySchema.partial(),
      response: botResourceSchema,
    },
    handler: async ({ params, body, user }) =>
      this.service.update(params.projectId, params.botId, user!, body),
  });

  uploadBotAvatar = $action({
    method: "POST",
    path: "/projects/:projectId/bots/avatar",
    use: [this.ownsProject("bot:manage")],
    description:
      "Upload an image (JPEG, PNG, GIF or WebP, 2 MB at most) to use as a bot's avatar. Pass the `fileId` as `avatar` to create or update the bot.",
    schema: {
      params: z.object({ projectId: z.integer() }),
      body: z.object({ file: z.file({ maxBytes: 2 * 1024 * 1024 }) }),
      response: z.object({ fileId: z.uuid(), url: z.text() }),
    },
    handler: async ({ body, user }) => {
      // Resolved here, not held as a field: a controller stays pure.
      const file = await this.alepha
        .inject(ChatBuckets)
        .agentAvatars.upload(body.file, { user });
      return { fileId: file.id, url: `/api/files/${file.id}` };
    },
  });

  resetBot = $action({
    method: "POST",
    path: "/projects/:projectId/bots/:botId/reset",
    use: [this.ownsProject("bot:manage")],
    description:
      "Reset a built-in bot, named by its handle, to its defaults: the project's override of its host, agent account, model, playbook and tools is deleted. A project bot is refused.",
    schema: {
      params: this.botParams,
      response: botResourceSchema,
    },
    handler: async ({ params }) =>
      this.service.reset(params.projectId, params.botId),
  });

  deleteBot = $action({
    method: "DELETE",
    path: "/projects/:projectId/bots/:botId",
    use: [this.ownsProject("bot:manage")],
    description:
      "Delete a bot: its handle is free again, and its past answers keep its name and avatar. A built-in is never deleted: reset it instead.",
    schema: {
      params: this.botParams,
      response: okSchema,
    },
    handler: async ({ params }) => {
      await this.service.remove(params.projectId, params.botId);
      return { ok: true };
    },
  });
}
