import { $inject, z } from "alepha";
import { $command } from "alepha/command";

import { E2eRunner } from "../services/E2eRunner.ts";

export class E2eCommand {
  protected readonly runner = $inject(E2eRunner);

  public readonly e2e = $command({
    name: "e2e",
    description:
      "Run the browser tests of e2e/ with Playwright, on the built app and an empty database. Pass a filter to run only matching specs, e.g. `alepha e2e checkout login`",
    args: z
      .array(z.string())
      .meta({
        title: "filter",
        description:
          "Only run spec files whose path matches one of these strings",
      })
      .optional(),
    flags: z.object({
      config: z
        .string()
        .meta({ alias: "c" })
        .describe(
          "A Playwright config to use instead of Alepha's. It starts its own servers",
        )
        .optional(),
      dialect: z
        .enum(["sqlite", "postgres"])
        .describe(
          "The database of an app that keeps both. `postgres` uses the server POSTGRES_TEST_URL names, in a schema of its own",
        )
        .optional(),
      grep: z
        .string()
        .meta({ alias: "g" })
        .describe("Only run the tests whose title matches this pattern")
        .optional(),
      project: z
        .string()
        .meta({ alias: "p" })
        .describe(
          "Only run these Playwright projects, comma-separated: the devices, e.g. `Pixel 7`",
        )
        .optional(),
      shard: z
        .string()
        .regex(
          /^[1-9]\d*\/[1-9]\d*$/,
          "--shard takes <index>/<count>, e.g. 2/6",
        )
        .describe("Run one slice of the tests, `<index>/<count>` (e.g. `2/6`)")
        .optional(),
      headed: z.boolean().describe("Show the browser").optional(),
      ui: z.boolean().describe("Open Playwright's UI").optional(),
      debug: z.boolean().describe("Step through with the inspector").optional(),
    }),
    env: z.object({
      PLAYWRIGHT_ARGS: z
        .string()
        .describe("Additional arguments to pass to Playwright")
        .default("")
        .optional(),
    }),
    handler: async ({ run, root, flags, args, env }) => {
      await this.runner.run({
        root,
        run,
        config: flags.config,
        dialect: flags.dialect,
        // The command is one string, split on its way to the child: a value
        // is quoted, and `PLAYWRIGHT_ARGS` comes last.
        args: [
          ...(args ?? []).map((it) => JSON.stringify(it)),
          flags.grep && `--grep=${JSON.stringify(flags.grep)}`,
          ...(flags.project?.split(",") ?? [])
            .map((it) => it.trim())
            .filter(Boolean)
            .map((it) => `--project=${JSON.stringify(it)}`),
          flags.shard && `--shard=${flags.shard}`,
          flags.headed && "--headed",
          flags.ui && "--ui",
          flags.debug && "--debug",
          env.PLAYWRIGHT_ARGS,
        ].filter((it): it is string => Boolean(it)),
      });
    },
  });
}
