import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { $inject } from "alepha";

import { ViteUtils } from "../services/ViteUtils.ts";
import { BunParser } from "./BunParser.ts";

/**
 * Tailwind CSS v4 without its Vite plugin: the compiler and the scanner that
 * plugin is made of (`@tailwindcss/node`, `@tailwindcss/oxide`).
 *
 * `@source`, `@plugin`, `@config`, `@utility` and `source(none)` are the
 * compiler's own, so they read the same. The packages are looked up beside
 * `@tailwindcss/vite`, which an app already gets and which is not loaded here.
 */
export class BunTailwind {
  /**
   * The at-rules only Tailwind reads. An `@import` counts: the file it names
   * may be the one importing Tailwind.
   */
  protected static readonly RULES =
    /@(import|tailwind|apply|theme|source|utility|plugin|config|variant|custom-variant|reference)\b/;

  protected readonly viteUtils = $inject(ViteUtils);
  protected readonly parser = $inject(BunParser);
  protected readonly modules = new Map<
    string,
    Promise<TailwindModules | null>
  >();

  /**
   * Compile one stylesheet, its imports inlined, or return it as it is when it
   * has nothing for Tailwind or the app does not use it.
   */
  public async compile(opts: {
    root: string;
    path: string;
    css: string;
    minify: boolean;
    /**
     * Called with each file the stylesheet was made from.
     */
    onDependency?: (path: string) => void;
  }): Promise<string> {
    if (!BunTailwind.RULES.test(opts.css)) {
      return opts.css;
    }
    const modules = await this.load(opts.root);
    if (!modules) {
      return opts.css;
    }

    const compiler = await modules.node.compile(opts.css, {
      base: dirname(opts.path),
      from: opts.path,
      onDependency: (path: string) => opts.onDependency?.(path),
      shouldRewriteUrls: true,
    });
    const { root } = compiler;
    const sources = [
      ...(root === "none"
        ? []
        : root
          ? [{ ...root, negated: false }]
          : [{ base: opts.root, pattern: "**/*", negated: false }]),
      ...compiler.sources,
    ];
    const candidates = compiler.features
      ? new modules.oxide.Scanner({ sources }).scan()
      : [];
    // ⚠️ In dev too, where Tailwind's Vite plugin skips it. A class read in a
    // comment can make an invalid selector: a browser drops that one rule, and
    // Bun refuses the whole stylesheet. This drops it first.
    return modules.node.optimize(compiler.build(candidates), {
      file: opts.path,
      minify: opts.minify,
    }).code;
  }

  protected load(root: string): Promise<TailwindModules | null> {
    let modules = this.modules.get(root);
    if (!modules) {
      modules = this.find(root);
      this.modules.set(root, modules);
    }
    return modules;
  }

  protected async find(root: string): Promise<TailwindModules | null> {
    const url = await this.viteUtils.resolveTailwindcss(root);
    if (!url) {
      return null;
    }
    const from = fileURLToPath(url);
    const [node, oxide] = await Promise.all([
      this.parser.importFrom("@tailwindcss/node", from),
      this.parser.importFrom("@tailwindcss/oxide", from),
    ]);
    return { node, oxide };
  }
}

/**
 * The two packages, loaded from the app: `alepha` declares neither.
 */
interface TailwindModules {
  node: any;
  oxide: any;
}
