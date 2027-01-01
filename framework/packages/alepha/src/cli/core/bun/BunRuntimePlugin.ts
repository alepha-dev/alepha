import { BunAssets } from "./BunAssets.ts";

/**
 * The runtime plugin an app's server code needs when Bun runs it from source:
 * in the build, which renders its pages, and under `alepha dev`.
 *
 * It is a file and not an object, because the dev server hands it to another
 * process (`bun --preload`).
 */
export class BunRuntimePlugin {
  /**
   * An asset, or any file asked for as one. Bun itself answers `?raw`.
   */
  protected static readonly FILTER = new RegExp(
    `${BunAssets.FILTER.source}|^(?!.*\\.css\\?).*\\?(url|inline)$`,
    "i",
  );

  /**
   * The module to preload. `base` is the path the client's files are served
   * under.
   */
  public source(base: string): string {
    return `import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { extname } from "node:path";

const js = (contents) => ({ contents, loader: "js" });

Bun.plugin({
  name: "alepha",
  setup(build) {
    // A \`*.client.*\` file renders nothing on the server.
    build.onLoad({ filter: /\\.client\\.[cm]?[jt]sx?$/ }, ({ path }) => {
      const dependency = path.split("/node_modules/").slice(1).pop();
      return dependency && !dependency.startsWith("@alepha/")
        ? undefined
        : js("export default function ClientModule() { return null }");
    });
    build.onLoad({ filter: /\\.css$/ }, () => js("export default {}"));
    // The URL the client bundle emits the same file under, or the same content.
    build.onLoad({ filter: ${BunRuntimePlugin.FILTER} }, (args) => {
      const [path, query] = args.path.split("?");
      if (query === "inline") {
        const bytes = readFileSync(path);
        const url = extname(path) === ".svg"
          ? "data:image/svg+xml," + bytes.toString().replace(/[%#<>"\\s]/g, encodeURIComponent)
          : "data:" + Bun.file(path).type + ";base64," + bytes.toString("base64");
        return js(\`export default \${JSON.stringify(url)}\`);
      }
      const hash = createHash("sha256").update(readFileSync(path)).digest("hex").slice(0, 8);
      return js(\`export default \${JSON.stringify(${JSON.stringify(base)} + "asset." + hash + extname(path))}\`);
    });
  },
});
`;
  }
}
