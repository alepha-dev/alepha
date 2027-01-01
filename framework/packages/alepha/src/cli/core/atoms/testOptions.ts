import { $atom, z } from "alepha";
import type { TestUserConfig } from "vitest/config";

/**
 * The `test` options of `alepha.config.ts`, as Vitest names them.
 *
 * Merged over Alepha's defaults by `alepha test`: `root`, `globals: true`, a
 * `testTimeout` of 20 s, `node_modules` and dot-folders in `exclude`,
 * `@alepha/ui` in `server.deps.inline`, and in Lore CI 4 workers at most and 2
 * retries. Lists add up, the rest is replaced. On toolchain `bun`, an option Bun
 * has no equivalent for is refused by name.
 */
export type TestOptions = TestUserConfig;

/**
 * Test options atom for `alepha test`.
 *
 * Set from the `test` key of `alepha.config.ts`.
 */
export const testOptions = $atom({
  name: "alepha.cli.test.options",
  description: "Test options merged over Alepha's defaults",
  schema: z.custom<TestOptions>(
    (value) =>
      typeof value === "object" && value !== null && !Array.isArray(value),
    {
      message: "Expected a test configuration object",
    },
  ),
  default: {},
  serverOnly: true,
});
