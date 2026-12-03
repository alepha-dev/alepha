import { z } from "alepha";

import { projectCapabilityStateSchema } from "../../api/schemas/projectCapabilityStateSchema.ts";
import { projectParamsSchema } from "./projectParamsSchema.ts";

/**
 * `project_capability_list` (#Q4727): every capability the server's registry
 * declares, as `lore project capability list` prints it.
 */
export const capabilityListResultSchema = z.object({
  capabilities: z.array(projectCapabilityStateSchema),
});

/**
 * `project_capability_set` (#Q4727): one capability on or off, and/or some of
 * its options. The key and the option names are plain text, checked against
 * the registry by the tool, so an unknown one is answered with its name and
 * the ones that exist rather than a schema error.
 */
export const capabilitySetParamsSchema = projectParamsSchema
  .extend({
    key: z
      .text()
      .describe(
        "The capability, such as `plan` or `ship`. `project_capability_list` names them all.",
      ),
    enabled: z
      .boolean()
      .describe(
        "true turns the capability on, false turns it off (its options are then forgotten; its data is kept). Omit it to leave it as it is and only set options.",
      )
      .optional(),
    options: z
      .record(z.text(), z.boolean())
      .describe(
        'Options to set, by name, such as `{ "epics": true }`. Options not named keep their value.',
      )
      .optional(),
  })
  .strict();

/**
 * The capability as it stands after the write.
 */
export const capabilitySetResultSchema = projectCapabilityStateSchema;
