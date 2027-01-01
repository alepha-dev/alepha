import { $inject, z } from "alepha";
import { $command } from "alepha/command";

import { PreviewRunner } from "../services/PreviewRunner.ts";

export class PreviewCommand {
  protected readonly runner = $inject(PreviewRunner);

  /**
   * No `mode`: it would load `.env.production` in this process, whose
   * environment the server inherits.
   */
  public readonly preview = $command({
    name: "preview",
    description:
      "Build the project if `dist/` is stale, then run that production build on this machine",
    flags: z.object({
      port: z
        .integer()
        .min(0)
        .max(65535)
        .describe(
          "Port to serve on, ahead of SERVER_PORT (default: 3000, 0 picks a free one)",
        )
        .optional(),
      runtime: z
        .text()
        .meta({ aliases: ["r"] })
        .describe(
          "Runtimes to build for, as `alepha build --runtime` takes them: node, bun, workerd or static. The first one runs",
        )
        .optional(),
    }),
    handler: async ({ root, run, flags }) => {
      await this.runner.run({
        root,
        run,
        port: flags.port,
        runtime: flags.runtime,
      });
    },
  });
}
