import { Button, Segmented } from "@alepha/ui";
import { useRank } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { Play, RotateCw, Square } from "lucide-react";
import { useState } from "react";

import type { StackEnvironmentResource } from "../../../../../api/schemas/stackEnvironmentResourceSchema.ts";
import type { StackServicesResource } from "../../../../../api/schemas/stackServicesResourceSchema.ts";
import StackServiceBackups from "./StackServiceBackups.tsx";
import StackServiceDetails from "./StackServiceDetails.tsx";
import StackServiceLogsSection from "./StackServiceLogsSection.tsx";
import type { StackServiceRow } from "./stackServiceRow.ts";
import type { StackServiceSection } from "./stackServicesQuerySchema.ts";
import StackSidePanel from "./StackSidePanel.tsx";
import StackStatusDot from "./StackStatusDot.tsx";
import type { StackTarget } from "./stackTarget.ts";
import { useStackServiceState } from "./useStackServiceState.ts";
import {
  STACK_VERB_LABELS,
  type StackServiceVerb,
  useStackServiceVerb,
} from "./useStackServiceVerb.ts";

export interface StackServicePanelProps {
  target: StackTarget;
  environment: StackEnvironmentResource;
  row: StackServiceRow;
  deployed: boolean;
  volumes: StackServicesResource["volumes"];
  /** Seconds since the running service started, when reported. */
  uptime?: number;
  section: StackServiceSection;
  onSection: (section: StackServiceSection) => void;
  variableHref: (name: string) => `/${string}`;
  onClose: () => void;
}

/**
 * Everything about one service of the stack, beside the table: its details,
 * its logs, and its backups when it declares some.
 */
const StackServicePanel = (props: StackServicePanelProps) => {
  const { tr } = useI18n();
  const { can } = useRank();
  const verb = useStackServiceVerb(props.target);
  // The verb running: that one button spins, the others wait.
  const [running, setRunning] = useState<StackServiceVerb>();
  const { row, section } = props;
  const state = useStackServiceState(props.deployed)(row);
  const canWrite = can("deploy:manage");
  const live = props.deployed && row.service !== undefined;

  const verbButton = (action: StackServiceVerb) => (
    <Button
      size="sm"
      variant="minimal"
      intent={action === "stop" ? "danger" : undefined}
      disabled={!live || verb.loading}
      loading={verb.loading && running === action}
      data-testid={`stack-service-${action}`}
      onClick={() => {
        setRunning(action);
        void verb.run(row.name, action).finally(() => setRunning(undefined));
      }}
    >
      {action === "restart" ? (
        <RotateCw className="size-3.5" />
      ) : action === "stop" ? (
        <Square className="size-3.5" />
      ) : (
        <Play className="size-3.5" />
      )}
      {tr(STACK_VERB_LABELS[action])}
    </Button>
  );

  // What a link asked for shows even when nothing else would offer it.
  const sections = [
    { value: "details", label: tr("stacks.services.details") },
    ...(canWrite
      ? [
          {
            value: "logs",
            label: tr("stacks.services.logs"),
            disabled: !live,
          },
        ]
      : []),
    ...(row.backup || row.service?.backupKind || section === "backups"
      ? [{ value: "backups", label: tr("stacks.services.backups") }]
      : []),
  ];

  return (
    <StackSidePanel
      title={row.name}
      width={416}
      onClose={props.onClose}
      leading={<StackStatusDot state={state.health} />}
      meta={
        <span className="text-muted-foreground flex-none">{state.label}</span>
      }
      data-testid="stack-service-panel"
    >
      <div className="flex flex-none flex-wrap items-center gap-1 ps-4 pe-3 pb-3">
        <Segmented
          size="sm"
          tone="neutral"
          aria-label={row.name}
          options={sections}
          value={section}
          onChange={(value) => props.onSection(value as StackServiceSection)}
        />
        {canWrite && row.service ? (
          <div className="ms-auto flex items-center gap-1">
            {verbButton("restart")}
            {verbButton(
              row.service.state !== undefined && !row.service.running
                ? "start"
                : "stop",
            )}
          </div>
        ) : null}
      </div>
      {section === "logs" && canWrite && live ? (
        <StackServiceLogsSection
          target={props.target}
          service={row.name}
          replicas={row.service?.replicas?.length}
        />
      ) : (
        <div
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scroll region must take focus for the keyboard to scroll it (WCAG 2.1.1); the lint rule does not know scroll containers
          tabIndex={0}
          className="focus-visible:ring-ring/50 min-h-0 flex-1 overflow-y-auto outline-none focus-visible:ring-[3px] focus-visible:ring-inset"
        >
          {section === "backups" ? (
            <StackServiceBackups target={props.target} service={row.name} />
          ) : (
            <StackServiceDetails
              target={props.target}
              environment={props.environment}
              row={row}
              volumes={props.volumes}
              uptime={props.uptime}
              variableHref={props.variableHref}
            />
          )}
        </div>
      )}
    </StackSidePanel>
  );
};

export default StackServicePanel;
