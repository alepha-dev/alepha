import { dirname } from "node:path";

import { compile, optimize } from "@tailwindcss/node";
import { Scanner } from "@tailwindcss/oxide";
export default {
  name: "alepha-dev",
  setup(b: any) {
    b.onLoad({ filter: /\.css$/ }, async ({ path }: any) => {
      const css = await Bun.file(path).text();
      if (
        !/@import\s+["']tailwindcss|@tailwind|@apply|@theme|@source|@utility|@custom-variant|@plugin/.test(
          css,
        )
      )
        return undefined;
      const c: any = await compile(css, {
        base: dirname(path),
        from: path,
        onDependency() {},
        shouldRewriteUrls: true,
      } as any);
      const sources = [
        ...(c.root === "none"
          ? []
          : c.root === null
            ? [{ base: process.cwd(), pattern: "src/**/*", negated: false }]
            : [{ ...c.root, negated: false }]),
        ...c.sources,
      ];
      return {
        contents: optimize(c.build(new Scanner({ sources }).scan()), {
          file: path,
          minify: false,
        }).code,
        loader: "css",
      };
    });
  },
};
