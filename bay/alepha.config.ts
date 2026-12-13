import { defineConfig } from "alepha/cli/config";

import { repoFmt, repoLint } from "../framework/scripts/lint.config.ts";

/**
 * Lint and format the TypeScript Bay only. Until the Go code it replaces is
 * deleted, `bay/` also holds Go's `cmd/`, `internal/` and `docs/`, whose
 * testdata is pinned byte for byte by copies in Lore: the formatter must not
 * touch them.
 */
const goBay = ["cmd", "internal", "docs", "*.md", "compose.yml"];

export default defineConfig({
  lint: {
    ...repoLint,
    ignorePatterns: [...(repoLint.ignorePatterns ?? []), ...goBay],
  },
  fmt: {
    ...repoFmt,
    ignorePatterns: [...(repoFmt.ignorePatterns ?? []), ...goBay],
  },
});
