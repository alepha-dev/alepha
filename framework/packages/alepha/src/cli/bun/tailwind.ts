import { dirname } from "node:path";

import { compile, optimize } from "@tailwindcss/node";
import { Scanner } from "@tailwindcss/oxide";

/**
 * Prototype: Tailwind CSS in Bun.build, scanning what `@tailwindcss/vite` scans.
 */
export default {
  name: "alepha-tailwind",
  setup(b: any) {
    b.onLoad({ filter: /\.css$/ }, async ({ path }: any) => {
      const css = await Bun.file(path).text();
      // An import counts: the file it names may be the one importing Tailwind.
      if (
        !/@(import|tailwind|apply|theme|source|utility|plugin|custom-variant|reference)\b/.test(
          css,
        )
      ) {
        return undefined;
      }
      const compiler: any = await compile(css, {
        base: dirname(path),
        from: path,
        onDependency() {},
        shouldRewriteUrls: true,
      } as any);
      const { root } = compiler;
      const sources = [
        ...(root === "none"
          ? []
          : [
              root
                ? { ...root, negated: false }
                : { base: process.cwd(), pattern: "**/*", negated: false },
            ]),
        ...compiler.sources,
      ];
      const candidates = compiler.features
        ? new Scanner({ sources }).scan()
        : [];
      return {
        contents: optimize(compiler.build(candidates), {
          file: path,
          minify: false,
        }).code,
        loader: "css",
      };
    });
  },
};
