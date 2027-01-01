import { lore } from "@alepha/lore/cli";
import { defineConfig } from "alepha/cli/config";
import { infra } from "alepha/cli/infra";

/*
 * shop.alepha.dev is a demo: `deploy-shop-production` runs `alepha deploy` on
 * every green main, its data is disposable, and its secrets (APP_SECRET and
 * the Stripe test keys) come from the `shop-production` GitHub environment,
 * through the job env, and are sealed into its Lore copy on each deploy.
 */
export default defineConfig({
  // Dev ports live in the 33xx band, where no browser test runs. Every app
  // without a `dev.port` binds 5173.
  dev: { port: 3305 },
  e2e: {
    env: {
      // The built bundle, but not in production mode: `MockCheckoutController`
      // is an unauthenticated "mark as paid", which it refuses to be there.
      NODE_ENV: "development",
    },
    users: { admin: { role: "admin" } },
    playwright: {
      globalTimeout: 900_000,
      // The interface follows the browser's language, and the specs assert
      // French text. A visitor is anonymous unless a spec says otherwise.
      use: { locale: "fr-FR", user: null },
    },
  },
  plugins: [
    infra({
      // Deployed by Lore (#Q2778), the way `docs/alepha.config.ts` is:
      // `lore()` names the copy `shop/production` (the package name and the
      // environment key) in Lore project `alepha`, and Lore derives the name
      // `alepha-shop-production` from the project slug, which is the name of
      // the Worker, D1 and bucket `shop.alepha.dev` already runs on (#Q2576),
      // so the first deploy takes them over in place. The domain is the copy's
      // `url` in Lore, not a field here.
      //
      // No infra-level `project` here: it would prefix the app name Lore
      // receives (`alepha-shop`), and Lore prefixes its own project slug on
      // top, giving `alepha-alepha-shop-production`: a new Worker and an empty
      // database.
      environments: {
        production: lore({ project: "alepha" }),
      },
    }),
  ],
});
