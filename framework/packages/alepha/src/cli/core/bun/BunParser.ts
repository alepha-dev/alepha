import { createRequire } from "node:module";
import { dirname } from "node:path";

import { $inject, AlephaError } from "alepha";

import { SharedTools } from "../services/SharedTools.ts";
import type { SsrPreloadContext } from "../services/ViteUtils.ts";

/**
 * The syntax tree Bun does not expose: its bundler parses a file and keeps the
 * result to itself, while the `$page` and `$tool` transforms need one.
 *
 * `oxc-parser` is the parser Vite's own context gives those transforms, so they
 * read the same nodes on both toolchains.
 */
export class BunParser {
  protected readonly tools = $inject(SharedTools);
  protected parseSync?: (
    file: string,
    code: string,
    options?: Record<string, unknown>,
  ) => { program: any; errors: Array<{ severity: string; message: string }> };

  /**
   * Load the parser, once. {@link parse} is synchronous, as the transforms
   * expect.
   */
  public async load(): Promise<void> {
    this.parseSync ??= (await this.tools.load("oxc-parser")).parseSync;
  }

  public readonly parse = (code: string, options?: unknown): any => {
    const { lang = "js", astType = "js" } = (options ?? {}) as {
      lang?: string;
      astType?: string;
    };
    if (!this.parseSync) {
      throw new AlephaError("The parser is not loaded yet");
    }
    const { program, errors } = this.parseSync(`module.${lang}`, code, {
      lang,
      astType,
      sourceType: "module",
    });
    const error = errors.find((it) => it.severity === "Error");
    if (error) {
      throw new AlephaError(error.message);
    }
    return program;
  };

  /**
   * What a Vite plugin reads on `this` in its `transform`, answered by Bun's
   * resolver and this parser.
   */
  public readonly context: SsrPreloadContext = {
    parse: (code, options) => this.parse(code, options),
    resolve: async (source, importer) => {
      const id = this.resolve(source, dirname(importer));
      return id ? { id } : null;
    },
  };

  /**
   * The file an import names, or `undefined`.
   */
  public resolve(source: string, from: string): string | undefined {
    try {
      return Bun.resolveSync(source, from);
    } catch {
      return undefined;
    }
  }

  /**
   * Import a package from where another file finds it.
   */
  public async importFrom<T = any>(name: string, from: string): Promise<T> {
    return await import(createRequire(from).resolve(name));
  }
}
