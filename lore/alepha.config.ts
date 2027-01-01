import { defineConfig } from "alepha/cli/config";

import { repoFmt, repoLint } from "../framework/scripts/lint.config.ts";
import {
  RepoTestCommand,
  repoTest,
} from "../framework/scripts/test-command.ts";
import { LoreCommands } from "./scripts/commands.ts";

export default defineConfig({
  lint: repoLint,
  fmt: repoFmt,
  test: repoTest({ DATABASE_URL: ":memory:" }),
  plugins: [
    // `clean` and `verify` / `v`, each taking the slot of the CLI built-in of
    // the same name: the CLI keeps the last registration. Lore builds on the
    // framework's source in ../framework, resolved by `workspace:*`.
    LoreCommands,
    RepoTestCommand,
  ],
});
