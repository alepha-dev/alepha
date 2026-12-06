import { $inject, z } from "alepha";
import { $command } from "alepha/command";

import { infraProviderSchema } from "../schemas/infraProviderSchema.ts";
import { presetSchema } from "../schemas/presetSchema.ts";
import { ProjectScaffolder } from "../services/ProjectScaffolder.ts";

export class InitCommand {
  protected readonly scaffolder = $inject(ProjectScaffolder);

  /**
   * Ensure the project has the necessary Alepha configuration files.
   * Add the correct dependencies to package.json and install them.
   *
   * Every project gets the same full-stack shape: API (`src/api/`), web
   * (`src/web/`) and Tailwind. A single canonical layout is what makes an
   * Alepha project legible at a glance, to humans and to AI assistants alike.
   *
   * `--preset` branches above that line, never inside it: `saas` adds the
   * identity surface (`@alepha/ui` + auth / account / admin) on top of the
   * same skeleton, so the two shapes differ by what is present, not by where
   * anything lives. See {@link presetSchema}.
   */
  public readonly init = $command({
    name: "init",
    description: "Add missing Alepha configuration files to the project",
    args: z
      .text({
        title: "path",
        trim: true,
      })
      .optional(),
    flags: z.object({
      infra: infraProviderSchema.optional(),
      "lore-project": z
        .text({
          description:
            "With --infra lore: the Lore project slug. Defaults to the app's directory name.",
        })
        .optional(),
      "lore-url": z
        .text({
          description:
            "With --infra lore: the Lore instance, e.g. https://lore.example.com. Else LORE_URL, else asked for in a terminal.",
        })
        .optional(),
      preset: presetSchema
        .describe(
          "Project shape: 'default' (API + web + Tailwind) or 'saas' (adds @alepha/ui with auth, account and admin)",
        )
        .optional(),
      pm: z
        .enum(["yarn", "npm", "pnpm", "bun"])
        .describe("Package manager to use")
        .optional(),
      force: z
        .boolean()
        .meta({ aliases: ["f"] })
        .describe("Override existing files")
        .optional(),
    }),
    handler: async ({ run, flags, root, args, ask }) => {
      await this.scaffolder.init({
        run,
        ask,
        flags: {
          ...flags,
          loreProject: flags["lore-project"],
          loreUrl: flags["lore-url"],
        },
        root,
        args,
      });
    },
  });
}
