import {
  currentProjectAtom,
  hasCapability,
  ProjectExportCard,
} from "@lore/core/web";
import { useStore } from "alepha/react";

/**
 * Data section: export the project's quests, epics and folios, at the
 * bottom of Settings > Plan > Quests (#Q4443; on General until then, where
 * it showed even with Plan off). The card is core's (#E198), since it
 * exports Remember's folios as well as Plan's quests and epics.
 */
const ProjectSettingsDataSection = () => {
  const [project] = useStore(currentProjectAtom);

  // Plan's settings page: not offered with Plan off, even where the page is
  // reached by its address rather than the hidden Plan section (#Q4443).
  if (!project || !hasCapability(project, "plan")) return null;

  return <ProjectExportCard />;
};

export default ProjectSettingsDataSection;
