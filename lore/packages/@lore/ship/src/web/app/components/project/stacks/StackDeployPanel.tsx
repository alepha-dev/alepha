import { Button, CopyButton, TimeAgo } from "@alepha/ui";
import { useRank } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { Rocket, RotateCw, Undo2 } from "lucide-react";

import type { StackRevisionResource } from "../../../../../api/schemas/stackRevisionResourceSchema.ts";
import type { StackDeployRow } from "./stackDeployRow.ts";
import StackDeployStatus from "./StackDeployStatus.tsx";
import StackPanelSection from "./StackPanelSection.tsx";
import StackRevisionCompare from "./StackRevisionCompare.tsx";
import StackSidePanel from "./StackSidePanel.tsx";
import type { StackTarget } from "./stackTarget.ts";
import { useStackDeployChanges } from "./useStackDeployChanges.ts";

export interface StackDeployPanelProps {
  target: StackTarget;
  row: StackDeployRow;
  revisions: StackRevisionResource[];
  /** The revision that runs: what the panel's verb goes by. */
  applied?: number;
  /** Nothing can be deployed now: one runs already, or there is no machine. */
  blocked: boolean;
  deploying: boolean;
  rollingBack: boolean;
  onDeploy: () => void;
  onRollback: () => void;
  onClose: () => void;
}

/**
 * One deploy, or one revision never deployed here: why it failed, what it
 * changed, its compose file against another revision's, and the one verb its
 * revision takes against the one that runs.
 */
const StackDeployPanel = (props: StackDeployPanelProps) => {
  const { tr } = useI18n();
  const { can } = useRank();
  const changes = useStackDeployChanges()(props.row);
  const { row, applied } = props;
  const error = row.deploy?.error;
  const back = applied !== undefined && row.revision < applied;

  return (
    <StackSidePanel
      title={tr("stacks.revision.number", { args: [String(row.revision)] })}
      width={520}
      onClose={props.onClose}
      meta={
        <span className="flex flex-none items-center gap-2">
          <StackDeployStatus row={row} />
          {row.at ? (
            <span className="text-muted-foreground text-xs max-sm:hidden">
              <TimeAgo value={row.at} />
            </span>
          ) : null}
        </span>
      }
      actions={
        can("deploy:manage") ? (
          <Button
            size="sm"
            variant={applied === row.revision ? "outlined" : undefined}
            disabled={props.blocked}
            loading={back ? props.rollingBack : props.deploying}
            onClick={back ? props.onRollback : props.onDeploy}
            data-testid="stack-panel-deploy"
          >
            {back ? (
              <Undo2 className="size-3.5" />
            ) : applied === row.revision ? (
              <RotateCw className="size-3.5" />
            ) : (
              <Rocket className="size-3.5" />
            )}
            {back
              ? tr("stacks.rollback")
              : applied === row.revision
                ? tr("stacks.deploys.redeploy")
                : tr("stacks.deploys.verb")}
          </Button>
        ) : null
      }
      data-testid="stack-deploy-panel"
    >
      <div
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scroll region must take focus for the keyboard to scroll it (WCAG 2.1.1); the lint rule does not know scroll containers
        tabIndex={0}
        className="focus-visible:ring-ring/50 min-h-0 flex-1 overflow-y-auto outline-none focus-visible:ring-[3px] focus-visible:ring-inset"
      >
        {error ? (
          <StackPanelSection label={tr("stacks.deploys.error")}>
            <div className="flex items-start gap-1">
              <pre
                className="text-danger-text min-w-0 flex-1 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap"
                data-testid="stack-deploy-error"
              >
                {error}
              </pre>
              <CopyButton
                value={error}
                variant="minimal"
                label={tr("stacks.deploys.error.copy")}
                tooltip
              />
            </div>
          </StackPanelSection>
        ) : null}
        {changes ? (
          <StackPanelSection label={tr("stacks.deploys.col.changes")}>
            <p>{changes}</p>
          </StackPanelSection>
        ) : null}
        <StackRevisionCompare
          revisions={props.revisions}
          revision={row.revision}
        />
      </div>
    </StackSidePanel>
  );
};

export default StackDeployPanel;
