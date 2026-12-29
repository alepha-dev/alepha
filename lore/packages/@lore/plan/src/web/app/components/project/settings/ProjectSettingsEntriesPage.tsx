import { currentProjectAtom, SettingsEntriesRegistry } from "@lore/core/web";
import { useInject, useStore } from "alepha/react";

/**
 * Quests > Feedback (#Q6488): the sections modules register on
 * `SettingsEntriesRegistry`, Plan's Feedback then Ship's Errors, so this
 * package imports nothing from the other.
 */
const ProjectSettingsEntriesPage = () => {
  const [project] = useStore(currentProjectAtom);
  const registry = useInject(SettingsEntriesRegistry);

  if (!project) return null;

  return (
    <div className="flex flex-col gap-8">
      {registry.sections(project).map((section) => (
        <section.component key={section.key} />
      ))}
    </div>
  );
};

export default ProjectSettingsEntriesPage;
