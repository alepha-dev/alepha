import type { SourceMap } from "node:module";
import { posix } from "node:path";

import { $inject, AlephaError } from "alepha";
import { FileSystemProvider } from "alepha/system";

/**
 * Reads a stack trace of a built server back to its source files, with the
 * source maps `alepha build` wrote.
 *
 * Bun and Node apply a source map that sits beside the bundle they run. A
 * binary compiled ahead of time has none, so its frames name the bundle:
 *
 *     at connect (./server/bun/Diyklukw.js:10:7402)
 *
 * The position is exact, and `alepha compile --aot` keeps the maps in
 * `dist/sourcemaps/`, at the path the frame names.
 */
export class StackTraceResolver {
  /**
   * A position in a server chunk, whatever precedes `server/`: `./` in a
   * binary, `/app/` or `file:///app/` in a `dist/` that runs as is.
   */
  protected static readonly POSITION =
    /[^\s()"'\\]*?\b(server\/(?:bun|node|workerd)\/[\w./-]+?\.js):(\d+):(\d+)/g;

  protected readonly fs = $inject(FileSystemProvider);

  /**
   * Replace every position the maps know in `text`, which can be one stack
   * trace or a whole log, JSON lines included. Everything else, positions of
   * a chunk with no map among them, is returned as it was.
   *
   * @throws {AlephaError} when `maps` holds no map for any position of `text`
   */
  public async resolve(
    text: string,
    options: {
      /**
       * The directory holding `server/<runtime>/<chunk>.js.map`.
       */
      maps: string;
      /**
       * The build's output directory, relative to the project: source paths in
       * a map are relative to where the build wrote it.
       */
      dist?: string;
    },
  ): Promise<{ text: string; resolved: number; missing: string[] }> {
    const chunks = new Set<string>();
    for (const [, chunk] of text.matchAll(StackTraceResolver.POSITION)) {
      chunks.add(chunk);
    }

    const maps = new Map<string, SourceMap>();
    const missing: string[] = [];
    for (const chunk of chunks) {
      const map = await this.load(this.fs.join(options.maps, `${chunk}.map`));
      if (map) {
        maps.set(chunk, map);
      } else {
        missing.push(chunk);
      }
    }
    if (chunks.size > 0 && maps.size === 0) {
      throw new AlephaError(
        `No source map in '${options.maps}' for ${missing.join(", ")}. ` +
          "Pass the `dist/sourcemaps` of the very build the trace comes from: chunk names change with their content.",
      );
    }

    let resolved = 0;
    const output = text.replace(
      StackTraceResolver.POSITION,
      (position, chunk: string, line: string, column: string) => {
        // A frame counts from 1, a source map from 0.
        const entry = maps
          .get(chunk)
          ?.findEntry(Number(line) - 1, Number(column) - 1);
        if (!entry || !("originalSource" in entry)) {
          return position;
        }
        resolved++;
        const source = this.sourcePath(
          entry.originalSource,
          chunk,
          options.dist ?? "dist",
        );
        return `${source}:${entry.originalLine + 1}:${entry.originalColumn + 1}`;
      },
    );
    return { text: output, resolved, missing };
  }

  /**
   * A map's source, relative to the project rather than to the map.
   */
  protected sourcePath(source: string, chunk: string, dist: string): string {
    if (source.startsWith("/") || /^[a-z]+:/i.test(source)) {
      return source;
    }
    return posix.normalize(posix.join(dist, posix.dirname(chunk), source));
  }

  /**
   * Read one map with the runtime's own decoder, or nothing when there is no
   * such file.
   */
  protected async load(path: string): Promise<SourceMap | undefined> {
    if (!(await this.fs.exists(path))) {
      return undefined;
    }
    const { SourceMap } = await import("node:module");
    return new SourceMap(JSON.parse(await this.fs.readTextFile(path)));
  }
}
