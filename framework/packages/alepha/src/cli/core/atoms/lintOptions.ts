import { $atom, z } from "alepha";
import type { Oxlintrc } from "oxlint";

/**
 * Overrides merged over Alepha's base linter configuration.
 *
 * Typed by oxlint's own config shape (without `$schema` and `extends`, which
 * belong to standalone config files), which both toolchains read.
 */
export type LintOptions = Omit<Oxlintrc, "$schema" | "extends">;

/**
 * Options for the linter half of `alepha lint`.
 *
 * Set from the `lint` key of `alepha.config.ts` and merged over Alepha's base
 * config when `alepha lint` runs.
 */
export const lintOptions = $atom({
  name: "alepha.cli.lint.options",
  description: "Linter overrides merged over Alepha's base configuration",
  schema: z.custom<LintOptions>(
    (value) =>
      typeof value === "object" && value !== null && !Array.isArray(value),
    {
      message: "Expected an oxlint configuration object",
    },
  ),
  default: {},
  serverOnly: true,
});
