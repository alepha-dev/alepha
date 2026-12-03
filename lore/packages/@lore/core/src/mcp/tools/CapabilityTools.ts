import { $inject } from "alepha";
import { $tool } from "alepha/mcp";
import { BadRequestError } from "alepha/server";

import { ProjectCapabilityController } from "../../api/controllers/ProjectCapabilityController.ts";
import type { CapabilityKey } from "../../api/schemas/capabilityKeySchema.ts";
import { CapabilityRegistry } from "../../api/schemas/CapabilityRegistry.ts";
import {
  capabilityListResultSchema,
  capabilitySetParamsSchema,
  capabilitySetResultSchema,
} from "../schemas/capabilitySchemas.ts";
import { projectParamsSchema } from "../schemas/projectParamsSchema.ts";
import { ProjectTools } from "./ProjectTools.ts";

/**
 * A project's capabilities over MCP (#Q4727), as `lore project capability`
 * does from a shell (#Q3141), on the two actions the Capabilities settings
 * page calls. Keys and option names come from the server's registry
 * (`listCapabilities`), never from a list here.
 *
 * Both tools are Core, owned by no capability: a project with every
 * capability off is a legal state, and turning one back on must still work.
 */
export class CapabilityTools {
  protected readonly capabilities = $inject(ProjectCapabilityController);
  protected readonly projects = $inject(ProjectTools);
  protected readonly registry = $inject(CapabilityRegistry);

  project_capability_list = $tool({
    title: "List capabilities",
    description:
      "Every capability a project can have (`plan`, `remember`, `ship`, `chat`, ...), whether this project has it on, and each of its options with its value. Read it before project_capability_set: the keys and option names are the server's.",
    annotations: { readOnlyHint: true, idempotentHint: true },
    schema: {
      params: projectParamsSchema.strict(),
      result: capabilityListResultSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.projects.resolveProjectId(
        params.project,
        params.project_name,
      );
      const { items } = await this.capabilities.listCapabilities({
        params: { projectId },
      });
      return { capabilities: items };
    },
  });

  project_capability_set = $tool({
    title: "Set a capability",
    description:
      "Turn one of a project's capabilities on or off, and/or set some of its options; options not named keep their value, and a capability turned on starts from the options Settings preselects. Turning a capability off hides its surfaces and keeps its data, and forgets its options. Needs `capability:manage` (owner, Admin, or a rank given it), as Settings > Capabilities.",
    annotations: { readOnlyHint: false, idempotentHint: true },
    schema: {
      params: capabilitySetParamsSchema,
      result: capabilitySetResultSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.projects.resolveProjectId(
        params.project,
        params.project_name,
      );
      const { items } = await this.capabilities.listCapabilities({
        params: { projectId },
      });
      const current = items.find((it) => it.key === params.key);
      if (!current) {
        throw new BadRequestError(
          `No capability called "${params.key}". There are: ${items.map((it) => it.key).join(", ")}.`,
        );
      }

      const named = params.options ?? {};
      const known = new Set(current.options.map((option) => option.key));
      const unknown = Object.keys(named).filter((name) => !known.has(name));
      if (unknown.length > 0) {
        throw new BadRequestError(
          `${current.key} has no option ${unknown.map((it) => `"${it}"`).join(", ")}. Its options: ${[...known].join(", ") || "none"}.`,
        );
      }

      const naming = Object.keys(named).length > 0;
      if (params.enabled === undefined && !naming) {
        throw new BadRequestError(
          "Nothing to set: pass `enabled`, `options`, or both.",
        );
      }
      if (params.enabled === false && naming) {
        throw new BadRequestError(
          `Turning ${current.key} off forgets its options: pass \`options\` without \`enabled: false\`.`,
        );
      }
      const enabled = params.enabled ?? current.enabled;
      if (!enabled && naming) {
        throw new BadRequestError(
          `${current.key} is off, so it has no options to set: pass \`enabled: true\` to turn it on with them.`,
        );
      }

      // `setCapability` takes the options WHOLE: start from what is on now,
      // so the ones not named keep their value. Off to on starts from the
      // options the Settings switch preselects, as a first enable there does.
      const options = {
        ...(current.enabled
          ? Object.fromEntries(
              current.options.map((option) => [option.key, option.enabled]),
            )
          : this.registry.preselectedOptionsOf(current.key as CapabilityKey)),
        ...named,
      };
      await this.capabilities.setCapability({
        params: { projectId, key: current.key as CapabilityKey },
        body: enabled ? { enabled, options } : { enabled },
      });

      const after = await this.capabilities.listCapabilities({
        params: { projectId },
      });
      return after.items.find((it) => it.key === current.key)!;
    },
  });
}
