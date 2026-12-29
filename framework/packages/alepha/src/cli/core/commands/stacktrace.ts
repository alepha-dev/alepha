import { text as readText } from "node:stream/consumers";

import { $inject, $store, z } from "alepha";
import { $command } from "alepha/command";
import { $logger } from "alepha/logger";
import { FileSystemProvider } from "alepha/system";

import { buildOptions } from "../atoms/buildOptions.ts";
import { StackTraceResolver } from "../services/StackTraceResolver.ts";
import { WorkspaceCompiler } from "../services/WorkspaceCompiler.ts";

/**
 * Read a server's stack trace back to its source files.
 *
 *     pbpaste | alepha stacktrace
 *     alepha stacktrace --file error.log --maps ./sourcemaps
 *
 * For a binary compiled with `--aot`, whose frames name the bundle: Bun
 * applies no source map there. The maps stay with whoever built the binary,
 * in `dist/sourcemaps/`: keep them as an artifact of the build.
 */
export class StackTraceCommand {
  protected readonly log = $logger();
  protected readonly fs = $inject(FileSystemProvider);
  protected readonly resolver = $inject(StackTraceResolver);
  protected readonly build = $store(buildOptions);

  public readonly stacktrace = $command({
    name: "stacktrace",
    description:
      "Read a server stack trace, or a whole log, back to source files and lines, with the source maps of its build. Reads standard input unless --file is given.",
    flags: z.object({
      file: z
        .text({
          aliases: ["f"],
          description:
            "File holding the stack trace or the log (default: standard input).",
        })
        .optional(),
      maps: z
        .text({
          aliases: ["m"],
          description:
            "Directory of the source maps that build kept (default: `dist/sourcemaps`).",
        })
        .optional(),
    }),
    handler: async ({ flags, root }) => {
      const dist = this.build.output?.dist ?? "dist";
      const input = flags.file
        ? await this.fs.readTextFile(this.fs.resolve(root, flags.file))
        : await this.readInput();
      const { text, missing } = await this.resolver.resolve(input, {
        maps: flags.maps
          ? this.fs.resolve(root, flags.maps)
          : this.fs.join(root, dist, WorkspaceCompiler.SOURCE_MAPS),
        dist,
      });
      this.write(text);
      if (missing.length > 0) {
        this.log.warn(`No source map for ${missing.join(", ")}`);
      }
    },
  });

  /**
   * Standard input, whole. A method, so a spec can play it.
   */
  protected async readInput(): Promise<string> {
    return readText(process.stdin);
  }

  /**
   * The result goes to standard output on its own, so it can be piped.
   */
  protected write(text: string): void {
    process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
  }
}
