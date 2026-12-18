import { JobChildCardRegistry, ProjectShellRegistry } from "@lore/core/web";
import { $inject } from "alepha";
import { FolderGit2 } from "lucide-react";

import { useJobChildCiCards } from "../components/project/code/ci/useJobChildCiCards.tsx";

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
          name === "projectCode" ||
          name === "projectCodeRepo" ||
          name.startsWith("codeRepo"),
      },
    ]);

    this.shell.registerSettingsTab("general", {
      route: "projectSettingsCi",
      labelKey: "project.settings.tab.ci",
      capability: "build",
    });

    this.jobChildCards.register({
      key: "build-ci",
      order: 10,
      useCards: useJobChildCiCards,
    });
  }
}
