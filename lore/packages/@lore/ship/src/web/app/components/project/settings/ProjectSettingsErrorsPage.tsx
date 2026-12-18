import { Button } from "@alepha/ui";
import { SettingsRow, SettingsSection } from "@alepha/ui/settings";
import {
  currentProjectAtom,
  hasCapability,
  ProjectSettingsThreshold,
} from "@lore/core/web";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Ban } from "lucide-react";
import { useState } from "react";

import ProjectErrorRulesDialog from "../errors/ProjectErrorRulesDialog.tsx";
import ProjectSettingsErrorAutoResolve from "./ProjectSettingsErrorAutoResolve.tsx";
import ProjectSettingsTrustServerErrors from "./ProjectSettingsTrustServerErrors.tsx";

/**
 * Plan > Errors (#Q3703): whether server errors are trusted on arrival
 * (#Q4257) and the error Ignore rules, where the Errors inbox's settings
 * belong, beside the other Plan tabs. The page is Ship's, since the
 * rules and their dialog are, and Ship adds the tab to Plan's section.
 *
 * Ignore rules are standing configuration, not triage: the inbox is where
 * you decide about one failure that already happened, and a rule decides
 * what never lands at all. Rule mutations are owner-only server-side, so
 * this stays an owner-facing page; do not re-expose it on the inbox.
 */
const ProjectSettingsErrorsPage = () => {
  const { tr } = useI18n();
  const [project] = useStore(currentProjectAtom);
  const [rulesOpen, setRulesOpen] = useState(false);

  if (!project || !hasCapability(project, "ship")) return null;

  return (
    <>
      <SettingsSection id="errors" title={tr("project.menu.errors")}>
        <ProjectSettingsTrustServerErrors />
        <ProjectSettingsErrorAutoResolve />
        <SettingsRow
          label={tr("errors.rules.title")}
          description={tr("errors.rules.settingsDescription")}
        >
          <Button variant="outlined" onClick={() => setRulesOpen(true)}>
            <Ban className="size-4" />
            {tr("errors.rules.manage")}
          </Button>
        </SettingsRow>
        <ProjectSettingsThreshold kind="errors" bare />
      </SettingsSection>

      <ProjectErrorRulesDialog
        open={rulesOpen}
        projectId={project.id}
        onOpenChange={setRulesOpen}
      />
    </>
  );
};

export default ProjectSettingsErrorsPage;
