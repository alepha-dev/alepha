import { z } from "alepha";
import { createCommandMiddleware } from "alepha/command";

/**
 * The canonical `-p, --project` flag schema shared across project-scoped CLI
 * commands.
 */
export const PROJECT_FLAG_SCHEMA = z.object({
  project: z
    .text({
      aliases: ["p"],
      description: "The project, by slug or id. Defaults to LORE_PROJECT.",
    })
    .optional(),
});

/**
 * Flag-providing `$command` middleware that contributes `-p, --project` to
 * project-scoped commands without leaking it onto non-project commands.
 */
export const $projectFlag = (description?: string) =>
  createCommandMiddleware({
    name: "$projectFlag",
    flags: description
      ? z.object({
          project: z
            .text({
              aliases: ["p"],
              description,
            })
            .optional(),
        })
      : PROJECT_FLAG_SCHEMA,
  });
