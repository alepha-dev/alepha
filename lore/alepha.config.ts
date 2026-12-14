import { defineConfig } from "alepha/cli/config";

import { repoFmt, repoLint } from "../framework/scripts/lint.config.ts";
import { LoreCommands } from "./scripts/commands.ts";
import { ProdLogsCommand } from "./scripts/prod-logs.ts";

export default defineConfig({
  lint: repoLint,
  fmt: repoFmt,
  plugins: [
    // `clean` and `verify` / `v`, each taking the slot of the CLI built-in of
    // the same name: the CLI keeps the last registration. Lore builds on the
    // framework's source in ../framework, resolved by `workspace:*`.
    LoreCommands,
    // `prod-logs`: lore.alepha.app's Worker logs, from Workers Observability.
    ProdLogsCommand,
  ],
});
