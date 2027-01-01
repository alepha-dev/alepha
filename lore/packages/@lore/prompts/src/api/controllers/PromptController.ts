import {
  $ownsProject,
  AgentHostPlacementPreview,
  AgentJobs,
  ChatRoomPosts,
  HostJobs,
  PromptRegistry,
} from "@lore/core/api";
import {
  PROMPT_ARG_TYPES,
  PROMPT_NAME_PATTERN,
  agentHostPlacementSchema,
  agentRunSchema,
  promptResourceSchema,
} from "@lore/core/schemas";
import { $inject, z } from "alepha";
import { $action, okSchema } from "alepha/server";

import { promptCreateSchema } from "../schemas/promptCreateSchema.ts";
import { promptHostAgentSchema } from "../schemas/promptHostAgentSchema.ts";
import { promptHostSchema } from "../schemas/promptHostSchema.ts";
import { promptTitleSchema } from "../schemas/promptTitleSchema.ts";
import { promptWriteSchema } from "../schemas/promptWriteSchema.ts";
import { PromptRunService } from "../services/PromptRunService.ts";
import { PromptService } from "../services/PromptService.ts";

/**
 * A project's prompts (#E174, #Q4274): the built-ins merged with the
 * project's rows, and its custom prompts. Every member reads and renders
 * them (reading and copying a prompt needs no settings permission);
 * `prompt:manage` writes them.
 */
export class PromptController {
  protected readonly service = $inject(PromptService);
  protected readonly runs = $inject(PromptRunService);
  protected readonly agents = $inject(AgentJobs);
  protected readonly hostJobs = $inject(HostJobs);
  protected readonly placement = $inject(AgentHostPlacementPreview);
  protected readonly chatRoomPosts = $inject(ChatRoomPosts);
  protected readonly registry = $inject(PromptRegistry);

  protected readonly nameParams = z.object({
    projectId: z.integer(),
    name: z.text({ maxLength: 64 }),
  });

  listPrompts = $action({
    use: [
      $ownsProject({
        param: "projectId",
        capability: "prompts",
        requires: "project:read",
      }),
    ],
    method: "GET",
    path: "/projects/:projectId/prompts",
    description:
      "The project's prompts: the built-ins it can use, then its custom prompts.",
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: z.object({
        items: z.array(promptResourceSchema),
        /**
         * The pages a prompt can be pinned to (#Q4284), and the item type
         * each gives.
         */
        pages: z.array(
          z.object({
            key: z.text({ maxLength: 32 }),
            label: z.text({ maxLength: 64 }),
            gives: z.enum(PROMPT_ARG_TYPES).optional(),
          }),
        ),
      }),
    },
    handler: async ({ params, user }) => {
      return {
        pages: (await this.service.pages(params.projectId)).map(
          ({ key, label, gives }) => ({
            key,
            label,
            ...(gives ? { gives } : {}),
          }),
        ),
        items: await this.service.listFor(params.projectId, user),
      };
    },
  });

  /**
   * Lightweight list of the project's prompts without their full bodies
   * (#Q4817, #Q4964): what the header's jobs button, job views, pinned prompt
   * menus, and spotlight read on every page of a project. The whole list
   * carries each prompt's text, about 100 KB.
   */
  listPromptTitles = $action({
    use: [
      $ownsProject({
        param: "projectId",
        capability: "prompts",
        requires: "project:read",
      }),
    ],
    method: "GET",
    path: "/projects/:projectId/prompt-titles",
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: z.object({
        items: z.array(promptTitleSchema),
      }),
    },
    handler: async ({ params }) => ({
      items: (await this.service.list(params.projectId)).map(
        ({
          name,
          title,
          args,
          pins,
          pinStatuses,
          permission,
          host,
          agent,
          agentAccount,
        }) => ({
          name,
          title,
          args,
          pins,
          ...(pinStatuses ? { pinStatuses } : {}),
          permission,
          ...(host ? { host } : {}),
          ...(agent ? { agent } : {}),
          ...(agentAccount ? { agentAccount } : {}),
        }),
      ),
    }),
  });

  getPrompt = $action({
    use: [
      $ownsProject({
        param: "projectId",
        capability: "prompts",
        requires: "project:read",
      }),
    ],
    method: "GET",
    path: "/projects/:projectId/prompts/:name",
    schema: { params: this.nameParams, response: promptResourceSchema },
    handler: ({ params, user }) =>
      this.service.getFor(params.projectId, user, params.name),
  });

  createPrompt = $action({
    use: [
      $ownsProject({
        param: "projectId",
        capability: "prompts",
        requires: "prompt:manage",
      }),
    ],
    method: "POST",
    path: "/projects/:projectId/prompts",
    schema: {
      params: z.object({ projectId: z.integer() }),
      body: promptCreateSchema,
      response: promptResourceSchema,
    },
    handler: ({ params, body, user }) =>
      this.service.create(params.projectId, user, body),
  });

  updatePrompt = $action({
    use: [
      $ownsProject({
        param: "projectId",
        capability: "prompts",
        requires: "prompt:manage",
      }),
    ],
    method: "PATCH",
    path: "/projects/:projectId/prompts/:name",
    schema: {
      params: this.nameParams,
      body: promptWriteSchema,
      response: promptResourceSchema,
    },
    handler: ({ params, body, user }) =>
      this.service.update(params.projectId, user, params.name, body),
  });

  deletePrompt = $action({
    use: [
      $ownsProject({
        param: "projectId",
        capability: "prompts",
        requires: "prompt:manage",
      }),
    ],
    method: "DELETE",
    path: "/projects/:projectId/prompts/:name",
    schema: { params: this.nameParams, response: okSchema },
    handler: async ({ params }) => {
      await this.service.remove(params.projectId, params.name);
      return { ok: true };
    },
  });

  duplicatePrompt = $action({
    use: [
      $ownsProject({
        param: "projectId",
        capability: "prompts",
        requires: "prompt:manage",
      }),
    ],
    method: "POST",
    path: "/projects/:projectId/prompts/:name/duplicate",
    schema: {
      params: this.nameParams,
      body: z.object({
        name: z.string().regex(PROMPT_NAME_PATTERN),
        title: z.string().min(1).max(120).optional(),
      }),
      response: promptResourceSchema,
    },
    handler: ({ params, body, user }) =>
      this.service.duplicate(params.projectId, user, params.name, body),
  });

  /**
   * What one arg's select lists (#Q4280): the project's items of its type
   * whose status it accepts.
   */
  listPromptArgOptions = $action({
    use: [
      $ownsProject({
        param: "projectId",
        capability: "prompts",
        requires: "project:read",
      }),
    ],
    method: "GET",
    path: "/projects/:projectId/prompts/:name/args/:arg",
    schema: {
      params: z.object({
        projectId: z.integer(),
        name: z.text({ maxLength: 64 }),
        arg: z.text({ maxLength: 32 }),
      }),
      response: z.object({
        items: z.array(z.object({ value: z.string(), label: z.string() })),
      }),
    },
    handler: async ({ params, user }) => ({
      items: await this.service.argOptions(
        params.projectId,
        user,
        params.name,
        params.arg,
      ),
    }),
  });

  /**
   * The Agent hosts a run may pick (#Q4280): each one available. Empty, no
   * Run is offered.
   *
   * `items` lists every Agent host, the unavailable ones with their status,
   * against a run of `agent` (or `agentAccount`, else the project's
   * default) in `lane`: its New runs value, free slots and reason when it
   * does not fit; `auto` is the machine a run that names none would take
   * now, or why it would wait (#E274).
   */
  listPromptHosts = $action({
    use: [
      $ownsProject({
        param: "projectId",
        capability: "prompts",
        requires: "machine:read",
      }),
    ],
    method: "GET",
    path: "/projects/:projectId/prompt-hosts",
    schema: {
      params: z.object({ projectId: z.integer() }),
      query: z.object({
        lane: z.enum(["read", "write", "chat"]).optional(),
        agent: z.string().max(32).optional(),
        agentAccount: z.string().max(200).optional(),
      }),
      response: z.object({
        hosts: z.array(z.string()),
        items: z.array(promptHostSchema),
        auto: agentHostPlacementSchema,
        /**
         * Each host with the agent CLI the project's default account runs
         * there (#Q4636): the run dialog's Model select reads them.
         */
        agents: z.array(promptHostAgentSchema),
      }),
    },
    handler: async ({ params, query }) => {
      const choices = await this.agents.choices(params.projectId);
      const all = await this.hostJobs.agentHosts(params.projectId);
      const preview = all.length
        ? await this.placement.preview(params.projectId, query)
        : undefined;
      return {
        hosts: [...new Set(choices.map((it) => it.host))],
        items: all.map((host) => ({
          host: host.slug,
          newRuns: host.newRuns ?? "auto",
          available: host.status === "available",
          ...(host.status ? { status: host.status } : {}),
          ...(preview ? AgentHostPlacementPreview.fitOf(preview, host.id) : {}),
        })),
        auto: preview
          ? AgentHostPlacementPreview.autoOf(preview)
          : { waits: "This project has no Agent host" },
        agents: choices.flatMap((it) =>
          it.agent ? [{ host: it.host, agent: it.agent }] : [],
        ),
      };
    },
  });

  /**
   * The project's live bots (#Q4900), for picking which agent handle
   * posts a prompt's reply into a `room` arg.
   */
  listPromptChatAgents = $action({
    use: [
      $ownsProject({
        param: "projectId",
        capability: "prompts",
        requires: "project:read",
      }),
    ],
    method: "GET",
    path: "/projects/:projectId/prompt-chat-agents",
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: z.object({
        items: z.array(
          z.object({
            handle: z.text({ maxLength: 40 }),
            name: z.text({ maxLength: 80 }),
          }),
        ),
      }),
    },
    handler: async ({ params }) => ({
      items: await this.chatRoomPosts.listAgents(params.projectId),
    }),
  });

  /**
   * The folios a prompt may link as its rules (#Q6672), searched on each
   * keystroke of the settings select. It also needs the folios' own
   * `folio:read`, which the service checks.
   */
  listPromptRulesFolios = $action({
    use: [
      $ownsProject({
        param: "projectId",
        capability: "prompts",
        requires: "prompt:manage",
      }),
    ],
    method: "GET",
    path: "/projects/:projectId/prompt-rules-folios",
    schema: {
      params: z.object({ projectId: z.integer() }),
      query: z.object({ search: z.string().max(200).optional() }),
      response: z.object({
        items: z.array(
          z.object({ number: z.integer(), title: z.string().max(200) }),
        ),
      }),
    },
    handler: async ({ params, query, user }) => ({
      items: await this.service.searchRules(
        params.projectId,
        user,
        query.search ?? "",
      ),
    }),
  });

  /**
   * The text with its args filled, each item read with the caller's
   * permissions: what Copy puts on the clipboard.
   */
  renderPrompt = $action({
    use: [
      $ownsProject({
        param: "projectId",
        capability: "prompts",
        requires: "project:read",
      }),
    ],
    method: "POST",
    path: "/projects/:projectId/prompts/:name/render",
    schema: {
      params: this.nameParams,
      body: z.object({
        args: z.record(z.text({ maxLength: 32 }), z.text({ maxLength: 120 })),
      }),
      response: z.object({ text: z.string() }),
    },
    handler: async ({ params, body, user }) => ({
      text: (
        await this.service.render(
          params.projectId,
          user,
          params.name,
          body.args,
        )
      ).text,
    }),
  });

  /**
   * Run a prompt on an Agent host (#Q4275): a value per arg, and where it
   * runs. No source and no ref: they are the prompt's. The starter needs
   * the prompt's own permission besides `machine:read`.
   */
  runPrompt = $action({
    use: [
      $ownsProject({
        param: "projectId",
        capability: "prompts",
        requires: "machine:read",
      }),
    ],
    method: "POST",
    path: "/projects/:projectId/prompts/:name/run",
    schema: {
      params: this.nameParams,
      body: z.object({
        args: z
          .record(z.text({ maxLength: 32 }), z.text({ maxLength: 120 }))
          .optional(),
        host: agentRunSchema.shape.host,
        agentAccount: agentRunSchema.shape.agentAccount,
        agent: agentRunSchema.shape.agent,
        model: agentRunSchema.shape.model,
        /**
         * A run of this prompt that ended unfinished, continued in its
         * workspace and on its branch (#Q4340).
         */
        continue: z.uuid().optional(),
        /**
         * Confirms an option that needs it (#Q6102): without it, a run
         * taking one is refused.
         */
        confirm: z.boolean().optional(),
      }),
      response: z.object({
        /**
         * The job it started; absent when it waits behind a running one.
         */
        jobId: z.uuid().optional(),
        /**
         * Linked `Job` Agent Session room id (`chat_rooms.id`, #E236, #Q5597).
         */
        roomId: z.uuid().optional(),
        /**
         * The running job of the same args it waits behind (#Q4354), whose
         * end starts it: a prompt whose concurrency is `queue`.
         */
        queuedBehind: z.uuid().optional(),
        /**
         * The page of the job it started, or of the one it waits behind
         * (#Q6825).
         */
        url: z.string().optional(),
        /**
         * The machine that has the job, by slug, or why it still waits for
         * one (#E274).
         */
        machine: z.string().optional(),
        waits: z.string().optional(),
        /** Feedback items a triage left out for want of a member's trust. */
        skipped: z.array(z.integer()),
      }),
    },
    handler: ({ params, body, user }) =>
      this.runs.run(params.projectId, user, params.name, body),
  });
}
