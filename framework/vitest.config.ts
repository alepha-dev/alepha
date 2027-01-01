import { progressPlugin } from "alepha/testing/vitest";
import { defineConfig } from "vitest/config";

import { repoTest, serviceEnv } from "./scripts/test-command.ts";

const { env, testTimeout } = repoTest(serviceEnv);

/**
 * The specs about Node.js, and nothing else: `yarn test` runs every other one
 * with `bun test` (`scripts/test-command.ts`).
 */
export default defineConfig({
  plugins: [progressPlugin()],
  test: {
    include: ["**/*.node.spec.{ts,tsx}"],
    exclude: ["**/node_modules/**", "**/dist/**", "**/.claude/**"],
    globals: true,
    env,
    testTimeout,
    hookTimeout: testTimeout,
  },
});
