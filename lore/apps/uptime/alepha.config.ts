import { defineConfig } from "alepha/cli/config";
import { cloudflare, infra } from "alepha/cli/infra";

/*
 * The uptime Worker watches Lore from outside Lore (#Q4863): deployed by the
 * Deploy workflow beside it, straight onto Cloudflare and never through
 * Lore, and configured by its own secrets (UPTIME_URLS, UPTIME_EMAILS,
 * EMAIL_FROM), never by Lore at run time. No route: its cron trigger is all
 * it answers to.
 */
export default defineConfig({
  plugins: [
    infra({
      name: "lore-uptime",
      environments: {
        production: cloudflare({}),
      },
    }),
  ],
});
