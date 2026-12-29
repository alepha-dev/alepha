import { SettingsSection } from "@alepha/ui/settings";
import {
  ProjectSettingsCapabilitySection,
  ProjectShellRegistry,
} from "@lore/core/web";
import { useInject } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import { useEffect } from "react";

import type { WorkRouter } from "../../../WorkRouter.ts";

/**
 * The tab each anchor of this page became. Every section sat here, on an
 * anchor, until #Q6488, and people hold those links.
 */
const TAB_OF_ANCHOR = {
  "#areas": "projectSettingsAreas",
  "#board": "projectSettingsBoard",
  "#tags": "projectSettingsTagColors",
  "#feedback": "projectSettingsFeedback",
  "#errors": "projectSettingsFeedback",
} as const;

/**
 * Settings > Quests, first tab: Plan's own options. The board's columns, the
 * areas, the tag colours and what comes in from outside have a tab each
 * (#Q6488).
 */
const ProjectSettingsWorkPage = () => {
  const { tr } = useI18n();
  const shell = useInject(ProjectShellRegistry);
  const router = useRouter<WorkRouter>();

  // In the browser only: a server never receives the anchor. The path is
  // read too, since this effect runs before the router writes the address:
  // coming from `/work/feedback#errors`, it would send the reader back.
  useEffect(() => {
    const { hash, pathname } = window.location;
    if (!/\/work\/?$/.test(pathname) || !(hash in TAB_OF_ANCHOR)) return;
    const page = TAB_OF_ANCHOR[hash as keyof typeof TAB_OF_ANCHOR];
    const anchor = hash === "#errors" ? hash : "";
    void router.push(`${router.path(page)}${anchor}`, { replace: true });
  }, [router]);

  // "Block a release on a failing Must" is the Requirements tab's
  // (#Q4259), listed only while Requirements is on.
  const planOptions = shell
    .settingsOptions("plan")
    .filter((option) => option !== "blockFailingMust");

  return (
    <SettingsSection id="quests" title={tr("project.settings.tab.quests")}>
      <ProjectSettingsCapabilitySection
        capability="plan"
        master={false}
        bare
        options={planOptions}
      />
    </SettingsSection>
  );
};

export default ProjectSettingsWorkPage;
