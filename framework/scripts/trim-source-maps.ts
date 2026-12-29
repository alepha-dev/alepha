import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";

interface SourceMap {
  sourceRoot?: string;
  sources: Array<string | null>;
  sourcesContent?: Array<string | null>;
}

/**
 * Drop from every `.js.map` of `distDir` the text of the sources the package
 * publishes in `srcDir` anyway, and answer how many copies went (#Q6499).
 *
 * The bundler embeds each source whole, once per entry that contains it:
 * 19 MB of the 85 MB an install of `alepha` took. A map names its sources by
 * relative path, so a debugger opens the published file instead.
 *
 * A source the package does not publish (a bundled dependency) keeps its
 * text: the map is the only place it can be read.
 */
export const trimSourceMaps = async (
  distDir: string,
  srcDir: string,
): Promise<number> => {
  const published = resolve(srcDir) + sep;
  let trimmed = 0;

  for (const file of await readdir(distDir, { recursive: true })) {
    if (!file.endsWith(".js.map")) continue;
    const path = join(distDir, file);
    const map: SourceMap = JSON.parse(await readFile(path, "utf8"));
    if (!map.sourcesContent) continue;

    let changed = false;
    const contents = map.sourcesContent.map((content, index) => {
      const source = map.sources[index];
      if (content === null || !source) return content;
      const origin = resolve(dirname(path), map.sourceRoot ?? "", source);
      if (!origin.startsWith(published) || !existsSync(origin)) return content;
      changed = true;
      trimmed++;
      return null;
    });
    if (!changed) continue;

    if (contents.some((content) => content !== null)) {
      map.sourcesContent = contents;
    } else {
      delete map.sourcesContent;
    }
    await writeFile(path, JSON.stringify(map));
  }

  return trimmed;
};
