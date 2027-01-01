import { JobKeyService } from "@lore/core/api";
import { ProjectTools } from "@lore/core/mcp";
import {
  PROMPT_ARG_TYPES,
  type PromptArg,
  type PromptArgType,
  projectParamsSchema,
  promptResourceSchema,
} from "@lore/core/schemas";
import { $inject } from "alepha";
import { $tool } from "alepha/mcp";
import { BadRequestError, ForbiddenError, okSchema } from "alepha/server";

import { PromptController } from "../../api/controllers/PromptController.ts";
import type { PromptWrite } from "../../api/schemas/promptWriteSchema.ts";
import {
  promptCreateParamsSchema,
  promptDuplicateParamsSchema,
  promptListResultSchema,
  promptNameParamsSchema,
  promptRenderParamsSchema,
  promptRenderResultSchema,
  promptRunParamsSchema,
  promptRunResultSchema,
  promptUpdateParamsSchema,
} from "../schemas/promptSchemas.ts";

/**
 * A project's prompts over MCP (#E174, #Q4282), each tool the twin of a
 * `lore prompt` command and doing no more. An agent job's key is
 * refused on every write and on a run, since a job never starts a job; a
 * chat bot's is not (#Q5896).
 */
export class PromptTools {
  /**
   * What a prompt is, said once in every description.
   */
  public static readonly WHAT =
    "A prompt is what Lore hands a coding agent: copied (prompt_render) or run on the project's Agent host (prompt_run), built-in or the project's own, with typed args and an optional trigger.";

  protected readonly controller = $inject(PromptController);
  protected readonly projects = $inject(ProjectTools);
  protected readonly keys = $inject(JobKeyService);

  protected project(input: { project?: number; project_name?: string }) {
    return this.projects.resolveProjectId(input.project, input.project_name);
  }

  /**
   * A job key may read prompts, never change or run one, except from a chat:
   * a chat bot is trusted, under its member's rights (#Q4901, #Q5896).
   */
  protected async refuseJobKey(): Promise<void> {
    const key = await this.keys.current();
    if (!key || this.keys.isChatCall(key)) return;
    throw new ForbiddenError(
      "An agent job cannot manage or run prompts: a job never starts a job",
    );
  }

  /**
   * `name:type`, `name:type:status|status`, or `name:choice:a|b`.
   */
  public static argsOf(values: string[]): PromptArg[] {
    return values.map((value) => {
      const [argName, type, accepts] = value.split(":");
      if (!argName || !PROMPT_ARG_TYPES.includes(type as PromptArgType)) {
        throw new BadRequestError(
          `'${value}' is no arg: write name:type, name:type:status|status or name:choice:a|b, a type among ${PROMPT_ARG_TYPES.join(", ")}`,
        );
      }
      return {
        name: argName,
        type: type as PromptArgType,
        ...PromptTools.optionsOf(type, accepts),
      };
    });
  }

  /**
   * What an arg's third part lists: an option of a choice ending in `!`
   * needs a confirmation (#Q6102).
   */
  public static optionsOf(
    type: string,
    list: string | undefined,
  ): Pick<PromptArg, "accepts" | "confirm"> {
    const options = (list ?? "").split("|").filter(Boolean);
    if (!options.length) return {};
    if (type !== "choice") return { accepts: options };
    const confirm = options
      .filter((it) => it.endsWith("!"))
      .map((it) => it.slice(0, -1));
    return {
      accepts: options.map((it) => it.replace(/!$/, "")),
      ...(confirm.length ? { confirm } : {}),
    };
  }

  /**
   * `arg=reference`, each.
   */
  public static setOf(values: string[] | undefined): Record<string, string> {
    const out: Record<string, string> = {};
    for (const value of values ?? []) {
      const at = value.indexOf("=");
      if (at < 1) {
        throw new BadRequestError(
          `'${value}' is no value: write arg=reference`,
        );
      }
      out[value.slice(0, at)] = value.slice(at + 1);
    }
    return out;
  }

  prompt_list = $tool({
    description: `The project's prompts: the built-ins it can use, then its own, each with its args (and the statuses each accepts), source, trigger, pins and last run. ${PromptTools.WHAT}`,
    annotations: { readOnlyHint: true, idempotentHint: true },
    schema: { params: projectParamsSchema, result: promptListResultSchema },
    handler: async ({ params }) =>
      this.controller.listPrompts({
        params: { projectId: await this.project(params) },
      }),
  });

  prompt_get = $tool({
    description: `One prompt, its words included, and its rules folio's text or why it cannot be read. ${PromptTools.WHAT}`,
    annotations: { readOnlyHint: true, idempotentHint: true },
    schema: { params: promptNameParamsSchema, result: promptResourceSchema },
    handler: async ({ params }) =>
      this.controller.getPrompt({
        params: { projectId: await this.project(params), name: params.name },
      }),
  });

  prompt_create = $tool({
    description: `Create a custom prompt: a name, its words, its args and its source. prompt_update sets its trigger and pins; timeout_seconds sets a run's time, idle_seconds how long its agent may stay silent. Needs prompt:manage. ${PromptTools.WHAT}`,
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: { params: promptCreateParamsSchema, result: promptResourceSchema },
    handler: async ({ params }) => {
      await this.refuseJobKey();
      return this.controller.createPrompt({
        params: { projectId: await this.project(params) },
        body: {
          name: params.name,
          text: params.text,
          ...(params.title ? { title: params.title } : {}),
          ...(params.description ? { description: params.description } : {}),
          ...(params.args ? { args: PromptTools.argsOf(params.args) } : {}),
          ...(params.source ? { source: params.source } : {}),
          ...(params.ref ? { ref: params.ref } : {}),
          ...(params.timeout_seconds
            ? { timeoutSeconds: params.timeout_seconds }
            : {}),
          ...(params.idle_seconds ? { idleSeconds: params.idle_seconds } : {}),
          ...(params.concurrency ? { concurrency: params.concurrency } : {}),
          ...(params.settle_seconds === undefined
            ? {}
            : { settleSeconds: params.settle_seconds }),
          ...(params.chat_skill === undefined
            ? {}
            : { chatSkill: params.chat_skill }),
          ...(params.pipeline ? { pipeline: params.pipeline } : {}),
        },
      });
    },
  });

  prompt_update = $tool({
    description: `Change a prompt in one call: a custom one's words, title, description and args; on any prompt, built-in included, its source and ref, where it runs (host, agent account, model), the folio of the project's own rules (rules), its trigger (on, check, a stored value per arg with set, its two ceilings, its settle window), whether it is enabled, the pages it is pinned to, and a run's time (timeout_seconds) and idle window (idle_seconds). Only the fields given change. The events of a trigger are event_catalog's. Needs prompt:manage. ${PromptTools.WHAT}`,
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: { params: promptUpdateParamsSchema, result: promptResourceSchema },
    handler: async ({ params }) => {
      await this.refuseJobKey();
      const body: PromptWrite = {
        ...(params.text ? { text: params.text } : {}),
        ...(params.title ? { title: params.title } : {}),
        ...(params.description === undefined
          ? {}
          : { description: params.description }),
        ...(params.args ? { args: PromptTools.argsOf(params.args) } : {}),
        ...(params.source ? { source: params.source } : {}),
        ...(params.ref === undefined ? {} : { ref: params.ref || null }),
        ...(params.host === undefined ? {} : { host: params.host || null }),
        ...(params.agentAccount === undefined
          ? {}
          : { agentAccount: params.agentAccount || null }),
        ...(params.agent === undefined ? {} : { agent: params.agent || null }),
        ...(params.model === undefined ? {} : { model: params.model || null }),
        ...(params.enabled === undefined ? {} : { enabled: params.enabled }),
        ...(params.on ? { on: params.on } : {}),
        ...(params.check ? { check: params.check } : {}),
        ...(params.set ? { argValues: PromptTools.setOf(params.set) } : {}),
        ...(params.max_per_hour ? { maxRunsPerHour: params.max_per_hour } : {}),
        ...(params.max_per_day ? { maxRunsPerDay: params.max_per_day } : {}),
        ...(params.pins ? { pins: params.pins } : {}),
        ...(params.concurrency ? { concurrency: params.concurrency } : {}),
        ...(params.settle_seconds === undefined
          ? {}
          : { settleSeconds: params.settle_seconds }),
        ...(params.timeout_seconds === undefined
          ? {}
          : { timeoutSeconds: params.timeout_seconds || null }),
        ...(params.idle_seconds === undefined
          ? {}
          : { idleSeconds: params.idle_seconds || null }),
        ...(params.chat_agent === undefined
          ? {}
          : { chatAgent: params.chat_agent || null }),
        ...(params.rules === undefined ? {} : { rules: params.rules || null }),
        ...(params.chat_skill === undefined
          ? {}
          : { chatSkill: params.chat_skill }),
        ...(params.pipeline === undefined
          ? {}
          : { pipeline: params.pipeline || null }),
      };
      return this.controller.updatePrompt({
        params: { projectId: await this.project(params), name: params.name },
        body,
      });
    },
  });

  prompt_duplicate = $tool({
    description: `Copy any prompt, a built-in included, into a custom one under a new name: its words, args and source, which no longer follow the built-in. Needs prompt:manage. ${PromptTools.WHAT}`,
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: promptDuplicateParamsSchema,
      result: promptResourceSchema,
    },
    handler: async ({ params }) => {
      await this.refuseJobKey();
      return this.controller.duplicatePrompt({
        params: { projectId: await this.project(params), name: params.name },
        body: {
          name: params.new_name,
          ...(params.title ? { title: params.title } : {}),
        },
      });
    },
  });

  prompt_delete = $tool({
    description: `Delete a custom prompt; its past jobs stay. A built-in cannot be deleted. Needs prompt:manage. ${PromptTools.WHAT}`,
    annotations: { readOnlyHint: false, destructiveHint: true },
    schema: { params: promptNameParamsSchema, result: okSchema },
    handler: async ({ params }) => {
      await this.refuseJobKey();
      return this.controller.deletePrompt({
        params: { projectId: await this.project(params), name: params.name },
      });
    },
  });

  prompt_render = $tool({
    description: `A prompt's words with its args filled, each item read with your permissions: what Copy puts on the clipboard. An item whose status the arg does not accept is refused. ${PromptTools.WHAT}`,
    annotations: { readOnlyHint: true, idempotentHint: true },
    schema: {
      params: promptRenderParamsSchema,
      result: promptRenderResultSchema,
    },
    handler: async ({ params }) =>
      this.controller.renderPrompt({
        params: { projectId: await this.project(params), name: params.name },
        body: { args: PromptTools.setOf(params.set) },
      }),
  });

  prompt_run = $tool({
    description: `Run a prompt on the project's Agent host, its args filled: answers the job's id, which job_get follows, and the machine that has it, or why it waits for one when it names none. While a run of the same args is going, a prompt whose concurrency is queue answers queuedBehind (the running job, whose end starts this run) and no jobId; one whose concurrency is unique refuses. An option that needs a confirmation is refused without confirm. The source is the prompt's own (prompt_update sets it), never given to a run. Needs host:read and the prompt's permission. An agent job cannot run one; a chat bot can, as its member. ${PromptTools.WHAT}`,
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: { params: promptRunParamsSchema, result: promptRunResultSchema },
    // The job's card in the conversation (#Q6825, #E275).
    ui: { view: () => import("../../view/JobCard.tsx") },
    handler: async ({ params }) => {
      await this.refuseJobKey();
      return this.controller.runPrompt({
        params: { projectId: await this.project(params), name: params.name },
        body: {
          ...(params.set || !params.continue
            ? { args: PromptTools.setOf(params.set) }
            : {}),
          ...(params.host ? { host: params.host } : {}),
          ...(params.agentAccount ? { agentAccount: params.agentAccount } : {}),
          ...(params.agent ? { agent: params.agent } : {}),
          ...(params.model ? { model: params.model } : {}),
          ...(params.continue ? { continue: params.continue } : {}),
          ...(params.confirm ? { confirm: true } : {}),
        },
      });
    },
  });
}
