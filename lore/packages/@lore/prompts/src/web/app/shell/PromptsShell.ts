import {
  PinnedPromptsSlot,
  ProjectShellRegistry,
  ProjectStatusBarRegistry,
  ShellExtensionRegistry,
  SpotlightSourceRegistry,
} from "@lore/core/web";
import { $inject } from "alepha";
import { SquareTerminal } from "lucide-react";

import JobSidePanel from "../components/jobs-header/JobSidePanel.tsx";
import PromptJobsButton from "../components/jobs-header/PromptJobsButton.tsx";
import PromptPinsMenu from "../components/pins/PromptPinsMenu.tsx";
import { usePromptPins } from "../components/pins/usePromptPins.tsx";
import { usePromptSpotlightGroup } from "../components/pins/usePromptSpotlightGroup.tsx";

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
  protected readonly extensions = $inject(ShellExtensionRegistry);
  protected readonly statusBar = $inject(ProjectStatusBarRegistry);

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
    // The job a row of that list opens, watched from any page (#Q4515).
    this.extensions.registerOverlay({
      key: "job-panel",
      component: JobSidePanel,
    });
  }
}
