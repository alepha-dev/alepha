import { SettingsSection } from "@alepha/ui/settings";
import { useI18n } from "alepha/react/i18n";

import ProjectSettingsCoverageTarget from "./ProjectSettingsCoverageTarget.tsx";
import { default as ProjectSettingsThreshold } from "./ProjectSettingsThreshold.tsx";

/**
 * General > Reports (#Q4059, #Q5613): groups the Quality report settings
 * (coverage target and coverage alert threshold) inside a labelled
 * `SettingsSection` so future report setting groups stack cleanly below it.
 */
const ProjectSettingsQualityPage = () => {
  const { tr } = useI18n();

  return (
    <div className="flex flex-col gap-8">
      <SettingsSection
        id="quality"
        title={tr("project.settings.tab.quality")}
        description={tr("project.settings.quality.description")}
      >
        <ProjectSettingsCoverageTarget bare />
        <ProjectSettingsThreshold kind="coverage" bare />
      </SettingsSection>
    </div>
  );
};

export default ProjectSettingsQualityPage;
