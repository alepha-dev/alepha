import { LoreCoreWeb } from "@lore/core/web";
import { $module } from "alepha";

import { PromptsDashboardMetrics } from "../api/services/PromptsDashboardMetrics.ts";
import { PromptsRouter } from "./app/PromptsRouter.ts";
import { PromptsI18n } from "./app/services/PromptsI18n.ts";
import { PromptsShell } from "./app/shell/PromptsShell.ts";
import type promptsEn from "./locales/en.ts";

/**
 * The browser-safe half of `@lore/prompts` (#E175): Settings > Prompts, the
 * job page, the run dialogs, and what it puts in core's web slots (the pins
 * button, the spotlight's prompt rows, the host's Agent switch).
 *
 * Registered by BOTH entries, `main.server.ts` and `main.browser.ts`: the
 * server renders and the browser hydrates from the same page registry.
 *
 * It imports another package's `./api` or `./mcp` as `import type` only.
 *
 * @module
 */
export const LorePromptsWeb = $module({
  name: "lore.prompts.web",
  // Core first: booting this module alone boots what it depends on.
  imports: [LoreCoreWeb],
  register(alepha) {
    // Injected rather than listed in `services`, as every package does: a
    // listed service is tagged with this module.
    alepha.inject(PromptsI18n);
    alepha.with(PromptsRouter);
    alepha.inject(PromptsShell);
    // The Running jobs card in the Add card panel (#Q4342).
    alepha.inject(PromptsDashboardMetrics);
  },
});

export { PromptsI18n } from "./app/services/PromptsI18n.ts";
export { PromptsRouter } from "./app/PromptsRouter.ts";
export { PromptsShell } from "./app/shell/PromptsShell.ts";
export { jobsListAtom } from "./app/components/jobs-header/jobsHeaderAtoms.ts";
export { promptPageAtom } from "./app/atoms/promptPageAtom.ts";
export {
  default as JobSessionActions,
  type JobSessionActionsProps,
} from "./app/components/host-jobs/JobSessionActions.tsx";
export {
  default as JobSilentActions,
  type JobSilentActionsProps,
} from "./app/components/host-jobs/JobSilentActions.tsx";
export {
  default as JobMoveMenu,
  type JobMoveMenuProps,
} from "./app/components/host-jobs/JobMoveMenu.tsx";
export {
  type JobLane,
  jobMachineOf,
  laneOf,
} from "./app/components/host-jobs/jobLane.ts";
export {
  default as JobSessionOperationalSection,
  type JobSessionOperationalSectionProps,
} from "./app/components/host-jobs/JobSessionOperationalSection.tsx";
export {
  default as PromptRunDialog,
  type PromptRunDialogProps,
} from "./app/components/run/PromptRunDialog.tsx";

/**
 * Prompts' router in the app's router registry (#Q3187).
 */
declare module "alepha/react/router" {
  interface Routers {
    lorePrompts: PromptsRouter;
  }
}

declare module "alepha/react/i18n" {
  interface Dictionaries {
    lorePrompts: typeof promptsEn;
  }
}
