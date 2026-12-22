import { join } from "node:path";
// Same signature as the specs' call to Vite's `build`, done by Bun.build.
export const build = async (o: any) => {
  const r = await Bun.build({
    entrypoints: [o.build.ssr],
    outdir: o.build.outDir,
    naming: "worker.js",
    target: "node",
    format: "esm",
    conditions: [...o.ssr.resolve.conditions, "import"],
    external: ["cloudflare:*", "node:*"],
    splitting: false,
    minify: false,
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [
      {
        name: "stub-bun",
        setup(b) {
          b.onResolve({ filter: /^bun:/ }, (a) => ({
            path: a.path,
            namespace: "stub",
          }));
          b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
            contents: "export const Database = undefined; export default {};",
            loader: "js",
          }));
          b.onResolve({ filter: /^[a-z_/]+$/ }, (a) =>
            require("node:module").builtinModules.includes(a.path)
              ? { path: `node:${a.path}`, external: true }
              : undefined,
          );
        },
      },
    ],
  });
  if (!r.success) throw new AggregateError(r.logs);
};
