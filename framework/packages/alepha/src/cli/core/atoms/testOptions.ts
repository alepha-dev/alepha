import { $atom, z } from "alepha";
import type { TestUserConfig } from "vitest/config";

/**
 * The `test` options of `alepha.config.ts`, as Vitest names them.
 *
 * Merged over Alepha's defaults (`root`, `globals: true`) by `alepha test`. On toolchain
 * `bun`, one Bun has no equivalent for is refused by name.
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
