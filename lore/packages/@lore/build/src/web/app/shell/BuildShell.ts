import { ProjectShellRegistry } from "@lore/core/web";
import { $inject } from "alepha";
import { FolderGit2, Workflow } from "lucide-react";

/**
 * Build's part of the project shell (#E162, #E219): Code in Build's sidebar
 * band whenever the `build` capability is enabled and the viewer holds
 * `code:read`. Quality stays permanently in `@lore/core` under Reports.
 */
export class BuildShell {
  protected readonly shell = $inject(ProjectShellRegistry);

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
          name === "projectCode" ||
          name === "projectCodeRepo" ||
          name.startsWith("codeRepo"),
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
  }
}
