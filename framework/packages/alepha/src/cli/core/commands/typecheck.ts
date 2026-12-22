import { $inject } from "alepha";
import { $command } from "alepha/command";

import { ProjectScaffolder } from "../services/ProjectScaffolder.ts";

export class TypecheckCommand {
  protected readonly scaffolder = $inject(ProjectScaffolder);

  /**
   * Run TypeScript type checking across the codebase with no emit.
   */
  public readonly typecheck = $command({
    name: "typecheck",
    aliases: ["tc"],
    description: "Check TypeScript types across the codebase",
    handler: async ({ run, root }) => {
      await this.scaffolder.ensureConfig(root, {
        tsconfigJson: true,
        checkWorkspace: true,
      });

      await run("bun check --no-script", { root, alias: "typecheck" });
    },
  });
}
