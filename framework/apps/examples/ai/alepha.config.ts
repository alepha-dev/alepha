import { defineConfig } from "alepha/cli/config";

export default defineConfig({
  // The 33xx band is the dev servers', where no browser test runs; 3315 is
  // this app's.
  dev: { port: 3315 },
  // The in-memory model answers from a script (`E2eScript`).
  e2e: { env: { AI_E2E: "1" } },
});
