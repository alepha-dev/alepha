import { $inject, z } from "alepha";
import { $command } from "alepha/command";

import type { BuildRuntimeDeclaration } from "../atoms/buildOptions.ts";
import { BunToolchain } from "../bun/BunToolchain.ts";
import { BuildPipeline } from "../services/BuildPipeline.ts";
import { BuildSlices } from "../services/BuildSlices.ts";

export class BuildCommand {
  protected readonly pipeline = $inject(BuildPipeline);
  protected readonly slices = $inject(BuildSlices);
  protected readonly bun = $inject(BunToolchain);

  public readonly build = $command({
    name: "build",
    mode: "production",
    description: "Build the project for production",
    flags: z.object({
      runtime: z
        .text()
        .meta({ aliases: ["r"] })
        .describe(
          "Runtimes to link the server for, comma-separated and in order: node, bun, workerd. The first is the primary: what the manifest names, what dist/package.json points at, and what a deployer spawns. e.g. --runtime node,workerd. `static` declares an app with no server at all.",
        )
        .optional(),
      inspect: z
        .boolean()
        .describe(
          "Bundle alepha/inspector into the server so `alepha mcp` can inspect this production build. It stays off until the process runs with ALEPHA_INSPECT=1; a build without the flag carries none of it. Not on workerd.",
        )
        .optional(),
      prebuilt: z
        .boolean()
        .describe(
          "Skip the bundle steps (Vite client/server + asset compression). Only regenerates target-specific deploy config (e.g. wrangler.jsonc). Use when `dist/` is already built and you just need the config refreshed.",
        )
        .optional(),
      ifStale: z
        .boolean()
        // Every other flag here is one word, so camelCase has no precedent to
        // follow and `--ifStale` reads badly. `--if-stale`, the kebab form the
        // CLI adds for every key, is the spelling meant to be used and written
        // down; the key stays camelCase because that is what the schema and
        // `flags.ifStale` need.
        .describe(
          "Build only when `dist/` is missing or older than the sources it was built from (src, public, migrations, package.json, index.html, alepha.config.*, tsconfig*.json, .env* and vite.config.*, of the app and of every workspace dependency it bundles), or was built for other runtimes or another `--inspect`. Use in a pipeline that builds and then runs the build, so the second invocation is a no-op instead of a full rebuild.",
        )
        .optional(),
    }),
    handler: async ({ flags, run, root }) => {
      if (await this.bun.handOver(root, "production")) {
        return;
      }
      await this.pipeline.build({
        root,
        run,
        // The flag is a comma-separated list so one flag carries the order.
        // It replaces the declaration outright rather than merging with it:
        // a caller that names a set means that set, and a union would make
        // `--runtime workerd` silently also build whatever the config asked
        // for.
        runtime: this.slices.parseFlag(flags.runtime) as
          | BuildRuntimeDeclaration
          | undefined,
        inspect: flags.inspect,
        prebuilt: flags.prebuilt,
        ifStale: flags.ifStale,
        // Whatever runs after the build in this process (a platform deploy)
        // reads the resolved runtime from the atom.
        persist: true,
      });
    },
  });
}
