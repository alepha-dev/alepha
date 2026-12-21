import {
  AgentTextRunSlot,
  PinnedPromptsSlot,
  ProjectShellRegistry,
  ProjectStatusBarRegistry,
  type ReportsFilter,
  ReportsTabRegistry,
  SpotlightSourceRegistry,
} from "@lore/core/web";
import { $inject } from "alepha";
import {
  CircleCheck,
  Play,
  Server,
  SquareTerminal,
  Terminal,
} from "lucide-react";

import PromptJobsButton from "../components/jobs-header/PromptJobsButton.tsx";
import PromptPinsMenu from "../components/pins/PromptPinsMenu.tsx";
import { usePromptPins } from "../components/pins/usePromptPins.tsx";
import { usePromptSpotlightGroup } from "../components/pins/usePromptSpotlightGroup.tsx";
import {
  useReportMachineOptions,
  useReportPromptOptions,
  useReportResultOptions,
  useReportStartedByOptions,
} from "../components/reports/useAgentsFilterOptions.ts";
import AgentTextRunDialog from "../components/run/AgentTextRunDialog.tsx";

/**
 * What Prompts puts in the project shell and in core's web slots (#E175):
 * Settings > Prompts, the pins button and hook Plan's and Ship's pages
 * draw, the spotlight's prompt rows, and the header's jobs button (#Q4514).
 *
 * Registered at boot, before the container locks.
 */
export class PromptsShell {
  protected readonly shell = $inject(ProjectShellRegistry);
  protected readonly pins = $inject(PinnedPromptsSlot);
  protected readonly spotlight = $inject(SpotlightSourceRegistry);
  protected readonly statusBar = $inject(ProjectStatusBarRegistry);
  protected readonly reports = $inject(ReportsTabRegistry);
  protected readonly agentTextRun = $inject(AgentTextRunSlot);

  constructor() {
    // Every member opens it: reading and copying a prompt needs no settings
    // permission; `prompt:manage` gates the writes. Listed only while the
    // project has the capability on.
    this.shell.registerSettings({
      key: "prompts",
      capability: "prompts",
      order: 50,
      labelKey: "project.settings.nav.prompts",
      icon: SquareTerminal,
      tabs: [
        {
          route: "projectSettingsPrompts",
          labelKey: "project.settings.tab.prompts",
          fullWidth: true,
          alsoOn: ["projectPrompt"],
        },
        {
          // A job belongs to the project (#Q4281): this is where its
          // members list theirs. Listed with the read its API asks.
          route: "projectSettingsPromptJobs",
          labelKey: "project.settings.tab.jobs",
          requires: "machine:read",
          fullWidth: true,
          alsoOn: ["projectJob"],
        },
      ],
    });
    this.pins.fill({ Button: PromptPinsMenu, usePins: usePromptPins });
    // A machine's alerts, run on an Agent host (#Q5854).
    this.agentTextRun.fill({ Dialog: AgentTextRunDialog });
    this.spotlight.register({
      key: "prompts",
      capability: "prompts",
      useGroup: usePromptSpotlightGroup,
    });
    // The project's agent jobs in flight, in the project footer status bar
    // right after pull requests (#Q4514, #Q5581).
    this.statusBar.register({
      key: "prompt-jobs",
      side: "left",
      order: 20,
      component: PromptJobsButton,
    });
    this.registerReports();
  }

  /**
   * Reports > Agents (#Q5977) and the filters only it honours.
   */
  protected registerReports(): void {
    this.reports.register({
      route: "reportsAgents",
      labelKey: "project.reports.nav.agents",
      order: 9.6,
      needs: "prompts",
      requires: "machine:read",
      filters: [
        "period",
        "compare",
        "prompt",
        "machine",
        "startedBy",
        "result",
      ],
      shown: ["prompt", "machine"],
    });
    const filter = (it: Omit<ReportsFilter, "needs">) =>
      this.reports.registerFilter({ ...it, needs: "prompts" });
    filter({
      key: "prompt",
      labelKey: "reports.filter.prompt",
      emptyKey: "reports.filter.prompt.all",
      icon: Terminal,
      useOptions: useReportPromptOptions,
    });
    filter({
      key: "machine",
      labelKey: "reports.filter.machine",
      emptyKey: "reports.filter.machine.all",
      icon: Server,
      useOptions: useReportMachineOptions,
    });
    filter({
      key: "startedBy",
      labelKey: "reports.filter.startedBy",
      emptyKey: "reports.filter.startedBy.all",
      icon: Play,
      useOptions: useReportStartedByOptions,
    });
    filter({
      key: "result",
      labelKey: "reports.filter.result",
      emptyKey: "reports.filter.result.all",
      icon: CircleCheck,
      useOptions: useReportResultOptions,
    });
  }
}
