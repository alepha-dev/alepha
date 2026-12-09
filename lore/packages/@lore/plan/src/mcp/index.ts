import { LoreCoreMcp } from "@lore/core/mcp";
import { $module } from "alepha";

import { EpicRefService } from "./services/EpicRefService.ts";
import { ProjectMemberResolver } from "./services/ProjectMemberResolver.ts";
import { WorkProjectContext } from "./services/WorkProjectContext.ts";
import { AreaTools } from "./tools/AreaTools.ts";
import { EpicTools } from "./tools/EpicTools.ts";
import { FeedbackTools } from "./tools/FeedbackTools.ts";
import { QuestTools } from "./tools/QuestTools.ts";
import { ReleaseTools } from "./tools/ReleaseTools.ts";

/**
 * The MCP tools and resources of `@lore/plan`, Lore as Jira: quests, epics, releases, areas, the kanban and feedback.
 *
 * Registered by `apps/lore/src/main.server.ts` beside `LorePlanApi`.
 *
 * @module
 */
export const LorePlanMcp = $module({
  name: "lore.plan.mcp",
  // Core first: booting this module alone boots what it depends on.
  imports: [LoreCoreMcp],
  services: [
    QuestTools,
    ReleaseTools,
    EpicTools,
    FeedbackTools,
    AreaTools,
    EpicRefService,
    ProjectMemberResolver,
    // The orientation sections each module registers on the core
    // `ProjectContextRegistry` (#E75, #Q2623); listed because nothing
    // injects them.
    WorkProjectContext,
  ],
});

// What code outside `src/` imports from this barrel: the entries, other
// packages and the specs (`apps/lore/test`, `apps/e2e`, Work's own `test/`).
// Everything else stays internal, reached by relative import.

export { AreaTools } from "./tools/AreaTools.ts";
export { EpicTools } from "./tools/EpicTools.ts";
export { FeedbackTools } from "./tools/FeedbackTools.ts";
export { QuestTools } from "./tools/QuestTools.ts";
export { ReleaseTools } from "./tools/ReleaseTools.ts";
