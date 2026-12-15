import { useInject, useStore } from "alepha/react";

import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import { SettingsEntriesRegistry } from "../../../registries/SettingsEntriesRegistry.ts";

/**
 * Settings > Plan > Entries (#Q5174): what comes into the project from
 * outside, in one tab where Feedback and Errors were two. Each section is
 * its module's (`SettingsEntriesRegistry`), shown under its own gate.
 */
const ProjectSettingsEntriesPage = () => {
  const [project] = useStore(currentProjectAtom);
  const registry = useInject(SettingsEntriesRegistry);
  if (!project) return null;
  const sections = registry.sections(project);
  return (
    <div className="flex flex-col gap-6" data-testid="settings-entries">
      {sections.map((section) => (
        <section.component key={section.key} />
      ))}
    </div>
  );
};

export default ProjectSettingsEntriesPage;
