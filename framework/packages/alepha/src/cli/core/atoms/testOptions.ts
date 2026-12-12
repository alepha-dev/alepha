import { $atom, z } from "alepha";
import type { TestUserConfig } from "vitest/config";

/**
 * Vitest `test` options declared in `alepha.config.ts`.
 *
 * Merged over Alepha's defaults (`root`, `globals: true`) by `alepha test`.
 */
export type TestOptions = TestUserConfig;

/**
 * Test options atom for `alepha test`.
 *
 * Set from the `test` key of `alepha.config.ts`.
 */
export const testOptions = $atom({
  name: "alepha.cli.test.options",
  description: "Vitest test options merged over Alepha's defaults",
  schema: z.custom<TestOptions>(
    (value) =>
      typeof value === "object" && value !== null && !Array.isArray(value),
    {
      message: "Expected a Vitest test configuration object",
    },
  ),
  default: {},
  serverOnly: true,
});
