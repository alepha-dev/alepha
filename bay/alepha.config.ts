import { defineConfig } from "alepha/cli/config";

import { repoFmt, repoLint } from "../framework/scripts/lint.config.ts";

/** Leave prose guides and root markdown files untouched by the TS formatter. */
const markdown = ["docs", "*.md"];

export default defineConfig({
  lint: {
    ...repoLint,
    ignorePatterns: [...(repoLint.ignorePatterns ?? []), ...markdown],
  },
  fmt: {
    ...repoFmt,
    ignorePatterns: [...(repoFmt.ignorePatterns ?? []), ...markdown],
  },
});
