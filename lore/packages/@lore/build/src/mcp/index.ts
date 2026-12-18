import { LoreCoreMcp } from "@lore/core/mcp";
import { $module } from "alepha";

import { LoreBuildApi } from "../api/index.ts";
import { CiTools } from "./tools/CiTools.ts";
import { CodePullRequestTools } from "./tools/CodePullRequestTools.ts";
import { CodeReadTools } from "./tools/CodeReadTools.ts";
import { CodeTools } from "./tools/CodeTools.ts";

/**
 * The MCP half of `@lore/build` (#E162, #E219).
 *
 * @module
 */
export const LoreBuildMcp = $module({
  name: "lore.build.mcp",
  imports: [LoreCoreMcp, LoreBuildApi],
  services: [CodeTools, CodeReadTools, CodePullRequestTools, CiTools],
});

export { CiTools } from "./tools/CiTools.ts";
export { CodePullRequestTools } from "./tools/CodePullRequestTools.ts";
export { CodeReadTools } from "./tools/CodeReadTools.ts";
export { CodeTools } from "./tools/CodeTools.ts";
