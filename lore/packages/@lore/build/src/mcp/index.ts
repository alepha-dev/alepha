import { LoreCoreMcp } from "@lore/core/mcp";
import { $module } from "alepha";

import { LoreBuildApi } from "../api/index.ts";
import { CiTools } from "./tools/CiTools.ts";
import { CodeReadTools } from "./tools/CodeReadTools.ts";
import { CodeStatusTools } from "./tools/CodeStatusTools.ts";

/**
 * The MCP half of `@lore/build` (#E162, #E219, #Q5694).
 *
 * @module
 */
export const LoreBuildMcp = $module({
  name: "lore.build.mcp",
  imports: [LoreCoreMcp, LoreBuildApi],
  services: [CodeReadTools, CodeStatusTools, CiTools],
});

export { CiTools } from "./tools/CiTools.ts";
export { CodeReadTools } from "./tools/CodeReadTools.ts";
export { CodeStatusTools } from "./tools/CodeStatusTools.ts";
