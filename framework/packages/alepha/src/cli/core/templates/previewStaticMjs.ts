/**
 * The server `alepha preview` runs for a static build: the one `alepha image`
 * bundles, from the app's own `alepha`.
 */
export const previewStaticMjs = () =>
  `
// Written by \`alepha preview\` on every run.
import { Alepha, run } from "alepha";
import { StaticSiteServer } from "alepha/server/static";

run(Alepha.create().with(StaticSiteServer));
`.trim() + "\n";
