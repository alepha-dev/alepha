import { useStore } from "alepha/react";

import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import ProjectExportCard from "../export/ProjectExportCard.tsx";
import ProjectUpdate from "../ProjectUpdate.tsx";
import ProjectSettingsDangerZoneSection from "./ProjectSettingsDangerZoneSection.tsx";
import ProjectSettingsGitHubSection from "./ProjectSettingsGitHubSection.tsx";

/**
 * Settings > General: the project's identity, its GitHub link, the export
 * of its data and the danger zone. The export card is here, a page every
 * project has, since #Q4866 (on Plan's page from #Q4443): it offers each
 * kind its capability allows, so a project with Remember alone exports its
 * folios.
 */
const ProjectSettingsGeneralPage = () => {
  const [project] = useStore(currentProjectAtom);

  if (!project) {
    return null;
  }

  return (
    <div className="flex flex-col gap-8">
      {/* The heading is the AutoForm group's own now, so this page no longer
          wraps the form to put one above it. */}
      <ProjectUpdate project={project} />

      <ProjectSettingsGitHubSection />

      <ProjectExportCard />

      <ProjectSettingsDangerZoneSection />
    </div>
  );
};

export default ProjectSettingsGeneralPage;
