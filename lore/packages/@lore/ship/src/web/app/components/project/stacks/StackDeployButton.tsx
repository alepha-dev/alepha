import { Button, useToast } from "@alepha/ui";
import { type I18n, useRank } from "@lore/core/web";
import { useAction, useClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import type { StackDeployController } from "../../../../../api/controllers/StackDeployController.ts";
import type { StackTarget } from "./stackTarget.ts";

export interface StackDeployButtonProps {
  target: StackTarget;
  latestRevision?: number;
}

/**
 * Deploys the stack's newest revision to the environment: the page's main
 * verb, in its plate (#Q4808). Absent without `deploy:manage` or a revision.
 */
const StackDeployButton = (props: StackDeployButtonProps) => {
  const { tr } = useI18n<I18n, "en">();
  const { can } = useRank();
  const toaster = useToast();
  const api = useClient<StackDeployController>();

  const deploy = useAction<[], boolean>(
    {
      handler: async () => {
        await api.deployStackEnvironment({ params: props.target, body: {} });
        toaster.success(tr("stacks.deploys.queued"));
        return true;
      },
      invalidates: [
        [
          "stack-deployments",
          props.target.projectId,
          props.target.environmentId,
        ],
        ["stacks", props.target.projectId],
        // The plate's services line reads it, on whichever tab is open.
        ["stack-services", props.target.projectId, props.target.environmentId],
      ],
    },
    [api, toaster, tr, props.target],
  );

  if (!can("deploy:manage") || !props.latestRevision) {
    return null;
  }
  return (
    <Button
      size="sm"
      loading={deploy.loading}
      onClick={() => void deploy.run()}
      data-testid="stack-deploy"
    >
      {tr("stacks.deploys.deploy", { args: [String(props.latestRevision)] })}
    </Button>
  );
};

export default StackDeployButton;
