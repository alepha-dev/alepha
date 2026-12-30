import { Badge } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { Check, CircleCheck, CircleX, LoaderCircle } from "lucide-react";

import type { StackDeployRow } from "./stackDeployRow.ts";
import { stackDeployStepKey } from "./stackDeployStep.ts";

export interface StackDeployStatusProps {
  row: StackDeployRow;
}

/**
 * What became of a deploy, or that a revision never had one here. One in
 * flight reads as the step it is at.
 */
const StackDeployStatus = (props: StackDeployStatusProps) => {
  const { tr } = useI18n();
  const { row } = props;
  switch (row.status) {
    case "live":
      return (
        <Badge variant="tint" tone="success" data-testid="stack-deploy-live">
          <CircleCheck className="size-3" aria-hidden />
          {tr("stacks.deploys.status.live")}
        </Badge>
      );
    case "failed":
      return (
        <Badge variant="tint" tone="danger">
          <CircleX className="size-3" aria-hidden />
          {tr("stacks.deploys.status.failed")}
        </Badge>
      );
    case "succeeded":
      return (
        <Badge variant="tint" tone="neutral">
          <Check className="size-3" aria-hidden />
          {tr("stacks.deploys.status.succeeded")}
        </Badge>
      );
    case "queued":
    case "running":
      return (
        <Badge variant="tint" tone="warning">
          <LoaderCircle
            className="size-3 animate-spin motion-reduce:animate-none"
            aria-hidden
          />
          {tr(
            stackDeployStepKey({ status: row.status, step: row.deploy?.step }),
          )}
        </Badge>
      );
    case "earlier":
      return (
        <Badge variant="tint" tone="neutral">
          {tr("stacks.deploys.status.earlier")}
        </Badge>
      );
    default:
      return (
        <Badge variant="outline">{tr("stacks.services.notDeployed")}</Badge>
      );
  }
};

export default StackDeployStatus;
