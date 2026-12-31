import { defineConfig } from "alepha/cli/config";

import { AlephaCommands } from "./scripts/commands.ts";
import { repoFmt, repoLint } from "./scripts/lint.config.ts";
import { PackageDocsCommand } from "./scripts/package-docs.ts";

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
  plugins: [
    // Register repository commands after the built-ins.
    AlephaCommands,
    PackageDocsCommand,
  ],
});
