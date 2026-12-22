/**
 * Prototype: bundles an app's client for `alepha dev`, and prints the files it read.
 *
 * usage: bun client.ts <appDir> <outDir> <entry...>
 */
import { join, resolve } from "node:path";

import tailwind from "./tailwind.ts";

const [app, outdir, ...entrypoints] = process.argv.slice(2) as [
  string,
  string,
  ...string[],
];
const result = await Bun.build({
  entrypoints,
  outdir,
  root: join(app, "src"),
  target: "browser",
  conditions: ["browser", "module", "import"],
  format: "esm",
  splitting: true,
  sourcemap: "linked",
  publicPath: "/_dev/",
  naming: {
    entry: "[name].[ext]",
    chunk: "[hash].[ext]",
    asset: "[hash].[ext]",
  },
  define: {
    "process.env.NODE_ENV": '"development"',
    "import.meta.env.BASE_URL": '"/"',
  },
  metafile: true,
  plugins: [tailwind],
  throw: false,
});
if (!result.success) {
  console.error(result.logs.map(String).join("\n"));
  process.exit(1);
}
console.log(
  JSON.stringify(
    Object.keys(result.metafile!.inputs).map((it) => resolve(app, it)),
  ),
);
