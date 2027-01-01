import { plugin } from "bun";

/**
 * Names a spec reads from a module's server half while the `browser` condition
 * gives it the other one.
 *
 * A `*.browser.spec` may declare a server in the same file as the page it
 * tests. Vite reads a missing export as `undefined` and goes on, where an ES
 * module refuses the import. So these names exist here, as `undefined`, and
 * the published `index.browser.ts` files stay as they are.
 */
const SERVER_NAMES: Record<string, string[]> = {
  "api/organizations": ["RankService"],
  "api/parameters": ["$parameter"],
  "api/webhooks": ["WebhookAddressResolver", "WebhookDestinationPolicy"],
  "orm/core": ["$repository", "DbCacheProvider"],
  security: ["ResourceGateMemoProvider", "SecurityProvider", "$permission"],
  "server/core": [
    "ServerRouterProvider",
    "serverApiOptions",
    "$action",
    "$route",
    "$sse",
    "ServerProvider",
    "ServerSurfaceProvider",
    "ServerTimingProvider",
    "serverRulesOptions",
  ],
};

plugin({
  name: "browser-entries",
  setup(build) {
    build.onLoad(
      { filter: /[\\/]alepha[\\/]src[\\/].*[\\/]index\.browser\.ts$/ },
      async ({ path }) => {
        const source = await Bun.file(path).text();
        const module = path
          .replaceAll("\\", "/")
          .replace(/^.*\/alepha\/src\/(.*)\/index\.browser\.ts$/, "$1");
        const names = (SERVER_NAMES[module] ?? [])
          .map((it) => `\nexport const ${it} = undefined;`)
          .join("");
        return { contents: source + names, loader: "ts" };
      },
    );
  },
});
