import { LoreCoreWeb } from "@lore/core/web";
import { $module } from "alepha";

/**
 * The browser half of `@lore/build` (#E219).
 *
 * Code browser routes and `BuildShell` join in #Q5379.
 *
 * @module
 */
export const LoreBuildWeb = $module({
  name: "lore.build.web",
  imports: [LoreCoreWeb],
  services: [],
});
