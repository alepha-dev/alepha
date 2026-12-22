import { JobChildCardRegistry, ProjectShellRegistry } from "@lore/core/web";
import { $inject } from "alepha";
import { FolderGit2, Workflow } from "lucide-react";

import { useJobChildCiCards } from "../components/project/code/ci/useJobChildCiCards.tsx";
import { useJobCommitCards } from "../components/project/code/job-cards/useJobCommitCards.tsx";

/**
 * Build's part of the project shell (#E162, #E219, #E236): Code in Build's
 * sidebar band whenever the `build` capability is enabled and the viewer holds
 * `code:read`, plus inline child CI step cards for `Job` Agent Sessions.
 * Quality stays permanently in `@lore/core` under Reports.
 */
export class BuildShell {
  protected readonly shell = $inject(ProjectShellRegistry);
  protected readonly jobChildCards = $inject(JobChildCardRegistry);

  constructor() {
    this.shell.registerNav("build", [
      {
        route: "projectCode",
        labelKey: "project.menu.code",
        icon: FolderGit2,
        group: "build",
        order: 10,
        permission: "code:read",
        activeOn: (name) =>
          name === "projectCode" || name.startsWith("codeRepo"),
      },
    ]);

    this.shell.registerSettings({
      key: "pipelines",
      capability: "build",
      order: 29,
      labelKey: "project.settings.nav.pipelines",
      icon: Workflow,
      tabs: [
        {
          route: "projectSettingsPipelines",
          labelKey: "project.settings.tab.pipelines",
          fullWidth: true,
          alsoOn: [
            "projectSettingsPipelineCreate",
            "projectSettingsPipelineEdit",
          ],
        },
        {
          route: "projectSettingsPipelineRuns",
          labelKey: "project.settings.tab.pipelineRuns",
          fullWidth: true,
          alsoOn: ["projectSettingsPipelineRun"],
        },
        {
          route: "projectSettingsPipelineOptions",
          labelKey: "project.settings.tab.pipelineOptions",
        },
      ],
    });

    this.jobChildCards.register({
      key: "build-ci",
      order: 10,
      useCards: useJobChildCiCards,
    });
    // A job's commit and push, with the lander's progress (#E245, #Q5770).
    this.jobChildCards.register({
      key: "build-commit",
      order: 23,
      useCards: useJobCommitCards,
    });
  }
}
