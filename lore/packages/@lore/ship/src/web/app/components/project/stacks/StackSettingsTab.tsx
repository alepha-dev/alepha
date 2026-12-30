import { PageOutline } from "@alepha/ui";
import { SettingsDangerSection, SettingsSection } from "@alepha/ui/settings";
import { useI18n } from "alepha/react/i18n";

import type { StackEnvironmentResource } from "../../../../../api/schemas/stackEnvironmentResourceSchema.ts";
import type { StackResource } from "../../../../../api/schemas/stackResourceSchema.ts";
import StackSettingsDelete from "./StackSettingsDelete.tsx";
import StackSettingsDomain from "./StackSettingsDomain.tsx";
import StackSettingsHost from "./StackSettingsHost.tsx";
import type { StackTarget } from "./stackTarget.ts";

export interface StackSettingsTabProps {
  target: StackTarget;
  stack: StackResource;
  environment: StackEnvironmentResource;
  machines: Array<{ id: string; slug: string; label?: string }>;
  projectSlug: string;
}

/**
 * How this environment is addressed, where it deploys, and its removal, laid
 * out as an app's Settings (#Q6643): the shared blocks, a reading measure, and
 * the outline on the right. Each section's `id` is part of the URL contract.
 */
const StackSettingsTab = (props: StackSettingsTabProps) => {
  const { tr } = useI18n();
  const { target, stack, environment } = props;
  return (
    <PageOutline
      title={tr("app.settings.outline")}
      className="p-4"
      contentClassName="flex max-w-3xl flex-col gap-4"
    >
      <SettingsSection id="general" title={tr("app.settings.general")}>
        <StackSettingsDomain target={target} environment={environment} />
      </SettingsSection>
      <SettingsSection
        id="host"
        title={tr("app.settings.host.title")}
        description={tr("stacks.settings.host.description")}
      >
        <StackSettingsHost
          target={target}
          stack={stack}
          environment={environment}
          machines={props.machines}
        />
      </SettingsSection>
      <SettingsDangerSection id="danger" title={tr("app.settings.danger")}>
        <StackSettingsDelete
          projectId={target.projectId}
          projectSlug={props.projectSlug}
          stack={stack}
          environment={environment}
        />
      </SettingsDangerSection>
    </PageOutline>
  );
};

export default StackSettingsTab;
