import { useI18n } from "alepha/react/i18n";
import {
  Bug,
  Inbox,
  Layers,
  SquareCheckBig,
  SquareTerminal,
} from "lucide-react";

import type { ProjectOverviewResource } from "../../../../api/schemas/projectResourceSchema.ts";
import {
  capabilityOption,
  hasCapability,
} from "../../helpers/projectCapabilities.ts";
import type { HomeOpenLink } from "./HomeOpenLinks.tsx";

/**
 * The Open buttons of one project: quests, running jobs, epics, errors and
 * feedback, each
 * only when the project has that feature on, the same switches that put the
 * entry in its sidebar. A feature that is off has nothing to count, and a "0"
 * for it would read as "all done" instead.
 *
 * The quest count comes with the project (`openQuestCount`), the others with
 * the board, so until the board arrives those read 0.
 */
export const useHomeOpenTags = (
  openCounts: Map<
    number,
    {
      runningJobs: number;
      epics: number;
      projectErrors: number;
      feedback: number;
    }
  >,
) => {
  const { tr } = useI18n();

  return (project: ProjectOverviewResource): HomeOpenLink[] => {
    const counts = openCounts.get(project.id);
    const tags: HomeOpenLink[] = [];
    if (hasCapability(project, "plan")) {
      tags.push({
        kind: "quests",
        route: "projectQuests",
        icon: SquareCheckBig,
        count: project.openQuestCount,
        label: tr("home.table.open.quests", {
          args: [String(project.openQuestCount)],
        }),
      });
    }
    if (hasCapability(project, "prompts")) {
      const count = counts?.runningJobs ?? 0;
      tags.push({
        kind: "jobs",
        route: "projectSettingsPromptJobs",
        icon: SquareTerminal,
        count,
        label: tr("home.table.open.jobs", { args: [String(count)] }),
      });
    }
    if (capabilityOption(project, "plan", "epics")) {
      const count = counts?.epics ?? 0;
      tags.push({
        kind: "epics",
        route: "projectEpics",
        icon: Layers,
        count,
        label: tr("home.table.open.epics", { args: [String(count)] }),
      });
    }
    if (capabilityOption(project, "ship", "track")) {
      const count = counts?.projectErrors ?? 0;
      tags.push({
        kind: "errors",
        route: "projectErrors",
        icon: Bug,
        count,
        label: tr("home.table.open.errors", { args: [String(count)] }),
      });
    }
    if (capabilityOption(project, "plan", "feedback")) {
      const count = counts?.feedback ?? 0;
      tags.push({
        kind: "feedback",
        route: "projectFeedback",
        icon: Inbox,
        count,
        label: tr("home.table.open.feedback", { args: [String(count)] }),
      });
    }
    return tags;
  };
};
