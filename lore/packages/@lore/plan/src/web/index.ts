import { LoreCoreWeb } from "@lore/core/web";
import { $module } from "alepha";

import { WorkDashboardMetrics } from "../api/services/WorkDashboardMetrics.ts";
import { WorkFlowDashboardMetrics } from "../api/services/WorkFlowDashboardMetrics.ts";
import { WorkPlanDashboardMetrics } from "../api/services/WorkPlanDashboardMetrics.ts";
import { WorkYourDashboardMetrics } from "../api/services/WorkYourDashboardMetrics.ts";
import { currentAssignedQuestsAtom } from "./app/atoms/currentAssignedQuestsAtom.ts";
import { currentEpicsAtom } from "./app/atoms/currentEpicsAtom.ts";
import { currentQuestAtom } from "./app/atoms/currentQuestAtom.ts";
import { currentReleasesAtom } from "./app/atoms/currentReleasesAtom.ts";
import { kanbanFiltersAtom } from "./app/atoms/kanbanFiltersAtom.ts";
import { kanbanReloadAtom } from "./app/atoms/kanbanReloadAtom.ts";
import { questLogCollapsedAtom } from "./app/atoms/questLogCollapsedAtom.ts";
import { questsViewAtom } from "./app/atoms/questsViewAtom.ts";
import { WorkAccountSections } from "./app/components/account/feedback/WorkAccountSections.ts";
import { WorkProjectLoader } from "./app/loaders/WorkProjectLoader.ts";
import { PlanI18n } from "./app/services/PlanI18n.ts";
import { WorkShell } from "./app/shell/WorkShell.ts";
import { WorkRouter } from "./app/WorkRouter.ts";
import type planEn from "./locales/en.ts";

/**
 * The browser-safe half of `@lore/plan`, Lore as Jira: quests, epics, releases, areas, the kanban and feedback: its pages, atoms and
 * dictionaries.
 *
 * Registered by BOTH entries, `main.server.ts` and `main.browser.ts`: the
 * server renders and the browser hydrates from the same page registry, so a
 * page known to one side only renders on the server and 404s after hydration.
 *
 * It imports another package's `./api` or `./mcp` as `import type` only:
 * a runtime import would bundle that package's server into the browser.
 *
 * @module
 */
export const LorePlanWeb = $module({
  name: "lore.plan.web",
  // Core first: booting this module alone boots what it depends on.
  imports: [LoreCoreWeb],
  atoms: [
    currentAssignedQuestsAtom,
    currentReleasesAtom,
    currentEpicsAtom,
    currentQuestAtom,
    kanbanFiltersAtom,
    kanbanReloadAtom,
    // Registered here, unlike most of the `current*` atoms, so the cookie
    // value is hydrated before the first render that reads it.
    questLogCollapsedAtom,
    questsViewAtom,
  ],
  register(alepha) {
    // Injected rather than listed in `services`: a listed service is tagged
    // with this module, and injecting it anywhere (a spec, a component
    // importing it from the barrel) would then register the whole module.
    //
    // The pages; Work's account page; its part of opening a project and of
    // the project shell (sidebar, settings, create menu, breadcrumbs,
    // references, tabs, prompts, pickers), on core's registries, which
    // nothing else would construct; and its dashboard metrics' declarative
    // half, which the browser needs to draw the tiles.
    alepha.inject(PlanI18n);
    alepha.with(WorkRouter);
    alepha.with(WorkAccountSections);
    alepha.inject(WorkProjectLoader);
    alepha.inject(WorkShell);
    alepha.inject(WorkDashboardMetrics);
    alepha.inject(WorkFlowDashboardMetrics);
    alepha.inject(WorkPlanDashboardMetrics);
    alepha.inject(WorkYourDashboardMetrics);
  },
});

// What code outside `src/` imports from this barrel: the entries, other
// packages and the specs (`apps/lore/test`, `apps/e2e`, Work's own `test/`).
// Everything else stays internal, reached by relative import.

export { PlanI18n } from "./app/services/PlanI18n.ts";
export { WorkRouter } from "./app/WorkRouter.ts";
export { currentReleasesAtom } from "./app/atoms/currentReleasesAtom.ts";
export { useReleaseLabel } from "./app/components/project/releases/useReleaseLabel.ts";
export { WorkAccountSections } from "./app/components/account/feedback/WorkAccountSections.ts";
export { buildQuestDiscussionEntries } from "./app/components/project/quest/questDiscussionEntries.ts";
export {
  ESTIMATE_PRESETS,
  formatEstimate,
} from "./app/components/project/quest/questEstimate.ts";
// What the assistant draws of the quests a bot writes (#Q6591).
export {
  type LiveQuest,
  useLiveQuests,
} from "./app/components/project/quest/useLiveQuests.ts";
export {
  QUEST_PRIORITY_ICONS,
  QUEST_PRIORITY_TEXT,
  QUEST_STATUS_ICON,
  QUEST_STATUS_LABEL_KEYS,
  QUEST_STATUS_TONE,
} from "./app/components/project/quest/questChips.ts";
export { formatQuestSize } from "./app/components/project/quest/questSize.ts";
export { default as QuestAssignee } from "./app/components/shared/QuestAssignee.tsx";
export { useQuestMutations } from "./app/components/shared/useQuestMutations.ts";
export { currentAreaAtom } from "./app/atoms/currentAreaAtom.ts";
export { WorkShell } from "./app/shell/WorkShell.ts";

/**
 * Work's routers in the app's router registry (#Q3187).
 */
declare module "alepha/react/router" {
  interface Routers {
    loreWork: WorkRouter;
  }
}

declare module "alepha/react/i18n" {
  interface Dictionaries {
    lorePlan: typeof planEn;
  }
}
