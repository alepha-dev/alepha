import type { HostJobResource } from "@lore/core/schemas";
import { useI18n } from "alepha/react/i18n";

export interface InspectorCredentialRowProps {
  credential: NonNullable<HostJobResource["input"]["credential"]>;
}

/**
 * The GitHub credential a job ran with (#Q6032), in the inspector's
 * Workspace tab: what tells a member why its push was refused.
 */
const InspectorCredentialRow = (props: InspectorCredentialRowProps) => {
  const { tr } = useI18n();
  return (
    <div className="flex min-h-[30px] items-center justify-between gap-2">
      <dt className="text-muted-foreground">
        {tr("assistant.inspector.credential")}
      </dt>
      <dd
        data-testid="inspector-workspace-credential"
        className="truncate text-xs"
      >
        {props.credential === "app"
          ? tr("assistant.inspector.credential.app")
          : tr("assistant.inspector.credential.host")}
      </dd>
    </div>
  );
};

export default InspectorCredentialRow;
