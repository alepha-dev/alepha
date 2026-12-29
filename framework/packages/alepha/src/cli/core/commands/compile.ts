import { $inject, $store, AlephaError, z } from "alepha";
import { $command } from "alepha/command";
import { $logger } from "alepha/logger";

import { desktopOptions } from "../atoms/desktopOptions.ts";
import { WorkspaceCompiler } from "../services/WorkspaceCompiler.ts";

/**
 * Compile `./dist` into one executable, its `public/` files inside it.
 *
 *     alepha build --runtime bun
 *     alepha compile --output my-app
 *
 * ## Why this is a command and not a build flag
 *
 * It used to be `alepha build --compile`, living in `buildOptions` and
 * reaching back into the build to constrain `target` to `bare` or `docker`. A
 * build option that constrains other build options is a knot, and untying it
 * is what let `--target` be retired at all.
 *
 * Standalone it is three sentences: take the bun slice, embed `public/`, emit
 * a binary.
 *
 * ## ⚠️ `./dist` only
 *
 * It never unpacks an archive. If you have one, unpack it first. The build
 * that produced `dist/` is the one thing that can say which slices are in it,
 * and an archive would need decompressing before this could even look.
 *
 * ## `--desktop`: a native macOS app
 *
 *     alepha compile --desktop --output notepad   # dist/<desktop.name>.app
 *
 * Reads the top-level `desktop` config (and nothing else does), resolves
 * `@alepha/desktop` from the app's dependencies, and builds the app in a
 * staging copy of `dist/`: `dist/` is consumed only once the bundle is
 * complete. macOS only, for this Mac's architecture. See
 * `WorkspaceCompiler.compileDesktop`.
 *
 * ## `--aot`: machine code, experimental
 *
 *     alepha compile --aot
 *
 * Bun 1.5 compiles the app ahead of time, for this machine only. See
 * `WorkspaceCompiler.compileCommand`.
 *
 * ## The options are flags, and there is no `compile:` config key
 *
 * Four settings (the binary name, the Bun triple, minification, ahead of
 * time) and a key nobody sets is worse than four flags. Measured before
 * deciding: no app in this monorepo set `build.compile`, so the rename this would have cost
 * downstream is zero, and the reason to keep it in config (repeating it on
 * every invocation) never applied. `alepha image` drives the triple itself
 * rather than reading one from config, which was the other candidate reason.
 */
export class CompileCommand {
  protected readonly log = $logger();
  protected readonly compiler = $inject(WorkspaceCompiler);
  protected readonly desktop = $store(desktopOptions);

  public readonly compile = $command({
    name: "compile",
    description:
      "Compile ./dist into one executable with its public/ files inside it. Needs a bun slice: `alepha build --runtime bun`.",
    flags: z.object({
      output: z
        .text({
          aliases: ["o"],
          description:
            "File name of the binary inside dist/ (default: `app`). `--output notepad` produces `dist/notepad`.",
        })
        .optional(),
      target: z
        .text({
          description:
            "Bun target triple, e.g. `bun-linux-arm64-musl` (default: this machine). ⚠️ A Bun binary is not fully static: the triple picks the libc, so a binary meant for a musl container must say so.",
        })
        .optional(),
      minify: z
        .boolean()
        .describe("Minify the compiled output (default: on).")
        .optional(),
      aot: z
        .boolean()
        .describe(
          "Experimental: compile to machine code ahead of time, for a faster start and less memory. Needs Bun 1.5 and builds for this machine only.",
        )
        .optional(),
      desktop: z
        .boolean()
        .describe(
          "Build a native macOS app, dist/<name>.app, from the top-level `desktop` config. Needs @alepha/desktop; macOS only, for this Mac's architecture.",
        )
        .optional(),
    }),
    handler: async ({ flags, root, run }) => {
      const name = flags.output ?? "app";
      if (!/^[a-z0-9][a-z0-9._-]*$/.test(name)) {
        throw new AlephaError(
          `Invalid binary name '${name}': use lowercase letters, digits, '.', '_' and '-', starting with a letter or a digit.`,
        );
      }

      if (flags.desktop) {
        if (flags.aot) {
          throw new AlephaError(
            "`--aot` cannot be used with `--desktop`: a desktop app is not compiled ahead of time. Drop one of them.",
          );
        }
        let app = "";
        await run({
          name: `compile --desktop → ${name}`,
          handler: async () => {
            app = await this.compiler.compileDesktop({
              root,
              name,
              target: flags.target,
              minify: flags.minify ?? true,
              // An unset atom is `{}`: no name means no desktop config.
              config: this.desktop.name ? { ...this.desktop } : undefined,
            });
          },
        });
        this.log.info(`Compiled ${name} → ${app}`);
        return;
      }

      // Ahead of time, the compiler names this machine itself: it has to tell
      // musl from glibc, which the ordinary default does not.
      const target =
        flags.target ??
        (flags.aot ? undefined : this.compiler.defaultBunTarget());

      let binary = "";
      await run({
        name: `compile${flags.aot ? " --aot" : ""} → ${name}${target ? ` (${target})` : ""}`,
        handler: async () => {
          binary = await this.compiler.compile({
            root,
            name,
            target,
            minify: flags.minify ?? true,
            aot: flags.aot ?? false,
          });
        },
      });

      this.log.info(`Compiled ${name} → ${binary}`);
    },
  });
}
