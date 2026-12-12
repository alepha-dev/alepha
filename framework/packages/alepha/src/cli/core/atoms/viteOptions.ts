import { $atom, z } from "alepha";
import type { PluginOption } from "vite";

/**
 * Extra Vite options declared in `alepha.config.ts`.
 *
 * Tailwind (`@tailwindcss/vite`) and Alepha's own plugins are wired in
 * automatically; declare extra Vite plugins here when a project needs them.
 */
export interface ViteOptions {
  /**
   * Extra Vite plugins merged into `alepha dev`, `alepha build` and
   * `alepha test`.
   */
  plugins?: PluginOption[];
}

/**
 * Vite options atom for CLI dev, build and test commands.
 *
 * Set from the `vite` key of `alepha.config.ts`.
 */
export const viteOptions = $atom({
  name: "alepha.cli.vite.options",
  description: "Extra Vite options merged into dev, build and test",
  schema: z.object({
    plugins: z.array(z.custom<PluginOption>()).optional(),
  }),
  default: {},
  serverOnly: true,
});
