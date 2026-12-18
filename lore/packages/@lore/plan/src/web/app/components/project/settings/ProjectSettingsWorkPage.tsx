import { SettingsSection } from "@alepha/ui/settings";
import {
  currentProjectAtom,
  ProjectSettingsCapabilitySection,
  ProjectShellRegistry,
  SettingsEntriesRegistry,
} from "@lore/core/web";
import { useInject, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import ProjectSettingsAreasPage from "./ProjectSettingsAreasPage.tsx";
import ProjectSettingsBoardPage from "./ProjectSettingsBoardPage.tsx";
import ProjectSettingsTagColors from "./ProjectSettingsTagColors.tsx";

/**
 * General > Quests (#Q5501, #Q5574): quest capability options, board columns,
 * areas, tag colours, and registered entries sections (Feedback, Errors)
 * consolidated into categorized `SettingsSection` blocks.
 */
const ProjectSettingsWorkPage = () => {
  const { tr } = useI18n();
  const [project] = useStore(currentProjectAtom);
  const shell = useInject(ProjectShellRegistry);
  const entriesRegistry = useInject(SettingsEntriesRegistry);
  // "Block a release on a failing Must" is the Requirements tab's
  // (#Q4259), listed only while Requirements is on.
  const planOptions = shell
    .settingsOptions("plan")
    .filter((option) => option !== "blockFailingMust");
  const entrySections = project ? entriesRegistry.sections(project) : [];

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

      {entrySections.map((section) => (
        <section.component key={section.key} />
      ))}
    </div>
  );
};

export default ProjectSettingsWorkPage;
