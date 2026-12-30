import { Button } from "@alepha/ui";
import { useRank } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";

import type { StackTarget } from "./stackTarget.ts";
import { useStackDeploy } from "./useStackDeploy.ts";

export interface StackDeployButtonProps {
  target: StackTarget;
  latestRevision?: number;
}

/**
 * Deploys the stack's newest revision to the environment: the page's main
 * verb, in its plate (#Q4808). Absent without `deploy:manage` or a revision.
 */
const StackDeployButton = (props: StackDeployButtonProps) => {
  const { tr } = useI18n();
  const { can } = useRank();
  const deploy = useStackDeploy(props.target.projectId);

  if (!can("deploy:manage") || !props.latestRevision) {
    return null;
  }
  return (
    <Button
      size="sm"
      loading={deploy.loading}
      onClick={() => void deploy.run(props.target)}
      data-testid="stack-deploy"
    >
      {tr("stacks.deploys.deploy", { args: [String(props.latestRevision)] })}
    </Button>
  );
};

export default StackDeployButton;
