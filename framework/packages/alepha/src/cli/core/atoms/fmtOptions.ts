import { $atom, z } from "alepha";
import type { OxfmtConfig } from "oxfmt";

/**
 * Overrides merged over Alepha's base formatter configuration.
 *
 * Typed by oxfmt's own config shape, which both toolchains read.
 */
export type FmtOptions = OxfmtConfig;

/**
 * Options for the formatter half of `alepha lint`.
 *
 * Set from the `fmt` key of `alepha.config.ts` and merged over Alepha's base
 * config when `alepha lint` runs.
 */
export const fmtOptions = $atom({
  name: "alepha.cli.fmt.options",
  description: "Formatter overrides merged over Alepha's base configuration",
  schema: z.custom<FmtOptions>(
    (value) =>
      typeof value === "object" && value !== null && !Array.isArray(value),
    {
      message: "Expected an oxfmt configuration object",
    },
  ),
  default: {},
  serverOnly: true,
});
