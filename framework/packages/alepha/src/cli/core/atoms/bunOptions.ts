import { $atom, z } from "alepha";

/**
 * Options of the `bun` toolchain's bundler, declared in `alepha.config.ts`.
 *
 * The `node` toolchain reads the same things from the app's `vite.config.ts`,
 * which `bun` never loads.
 */
export interface BunOptions {
  /**
   * The folder whose files are served as they are, relative to the project
   * root. `false` for none.
   *
   * @default "public"
   */
  publicDir?: string | false;

  /**
   * Extra `Bun.build` plugins, run ahead of Alepha's own.
   */
  plugins?: Bun.BunPlugin[];

  /**
   * Packages the server bundle leaves to `node_modules`, such as one with a
   * native addon. They become the `dependencies` of `dist/package.json`.
   */
  external?: string[];
}

/**
 * Bundler options of the `bun` toolchain, for `alepha build` and `alepha dev`.
 *
 * Set from the `bun` key of `alepha.config.ts`.
 */
export const bunOptions = $atom({
  name: "alepha.cli.bun.options",
  description: "Bundler options of the bun toolchain",
  schema: z.object({
    publicDir: z.union([z.string(), z.literal(false)]).optional(),
    plugins: z.array(z.custom<Bun.BunPlugin>()).optional(),
    external: z.array(z.string()).optional(),
  }),
  default: {},
  serverOnly: true,
});
