import { defineConfig } from "alepha/cli/config";

import { AlephaCommands } from "./scripts/commands.ts";
import { repoFmt, repoLint } from "./scripts/lint.config.ts";
import { PackageDocsCommand } from "./scripts/package-docs.ts";
import {
  RepoTestCommand,
  repoTest,
  serviceEnv,
} from "./scripts/test-command.ts";

export default defineConfig({
  lint: repoLint,
  fmt: {
    ...repoFmt,
    ignorePatterns: [
      ...(repoFmt.ignorePatterns ?? []),
      "apps/examples/mobile/ios",
      "apps/examples/mobile/android",
    ],
  },
  test: repoTest(serviceEnv),
  plugins: [
    // Register repository commands after the built-ins.
    AlephaCommands,
    PackageDocsCommand,
    RepoTestCommand,
  ],
});
