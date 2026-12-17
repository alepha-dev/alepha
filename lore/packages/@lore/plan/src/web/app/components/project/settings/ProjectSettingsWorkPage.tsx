import { SettingsSection } from "@alepha/ui/settings";
import {
  type I18n,
  ProjectSettingsCapabilitySection,
  ProjectShellRegistry,
} from "@lore/core/web";
import { useInject } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import ProjectSettingsAreasPage from "./ProjectSettingsAreasPage.tsx";
import ProjectSettingsBoardPage from "./ProjectSettingsBoardPage.tsx";
import ProjectSettingsTagColors from "./ProjectSettingsTagColors.tsx";

/**
 * Plan > Quests (#Q5501): quest capability options, board columns, areas, and
 * tag colours consolidated into categorized `SettingsSection` blocks modeled
 * after Settings > General.
 */
const ProjectSettingsWorkPage = () => {
  const { tr } = useI18n<I18n, "en">();
  const shell = useInject(ProjectShellRegistry);
  // "Block a release on a failing Must" is the Requirements tab's
  // (#Q4259), listed only while Requirements is on.
  const planOptions = shell
    .settingsOptions("plan")
    .filter((option) => option !== "blockFailingMust");

  return (
    <div className="flex flex-col gap-8">
      {planOptions.length > 0 && (
        <SettingsSection id="quests" title={tr("project.settings.tab.quests")}>
          <ProjectSettingsCapabilitySection
            capability="plan"
            master={false}
            bare
            options={planOptions}
          />
        </SettingsSection>
      )}

      <ProjectSettingsBoardPage />

      <ProjectSettingsAreasPage />

      <ProjectSettingsTagColors />
    </div>
  );
};

export default ProjectSettingsWorkPage;
