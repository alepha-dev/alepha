import { Button } from "@alepha/ui";
import { useRank } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { FileUp, Rocket, RotateCw, TriangleAlert } from "lucide-react";
import { useState } from "react";

import { stackDeployStepKey } from "./stackDeployStep.ts";
import StackRevisionUploadDialog from "./StackRevisionUploadDialog.tsx";
import type { StackTarget } from "./stackTarget.ts";
import { useStackDeploy } from "./useStackDeploy.ts";
import { useStackDeployments } from "./useStackDeployments.ts";
import { useStackVariables } from "./useStackVariables.ts";

export interface StackDeployButtonProps {
  target: StackTarget;
  stackName: string;
  /** The revision that runs, and the newest uploaded. */
  revision?: number;
  latestRevision?: number;
  /** Whether the environment, or its stack, names a machine. */
  hasMachine: boolean;
  /** The page's own tabs, where what blocks a deploy is fixed. */
  settingsHref: string;
  variablesHref: string;
}

/**
 * What the page can do to the whole stack: upload a revision, and deploy it
 * (#Q6639). Deploy says what it will do before it is pressed: send the
 * revision that waits, or the running one again, or why it cannot.
 *
 * The step of a deploy in flight shows to everyone; the verbs take
 * `deploy:manage`.
 */
const StackDeployButton = (props: StackDeployButtonProps) => {
  const { tr } = useI18n();
  const { can } = useRank();
  const deploy = useStackDeploy(props.target.projectId);
  const { inFlight } = useStackDeployments(props.target);
  const { missing } = useStackVariables(props.target);
  const [uploading, setUploading] = useState(false);

  const canWrite = can("deploy:manage");
  const newest = props.latestRevision;
  const waits = newest !== undefined && newest !== props.revision;
  const blocked =
    !newest || inFlight
      ? undefined
      : !props.hasMachine
        ? { label: tr("stacks.host.none"), href: props.settingsHref }
        : missing[0]
          ? {
              label: tr("stacks.variables.notSet", { args: [missing[0].name] }),
              href: `${props.variablesHref}?variable=${encodeURIComponent(missing[0].name)}`,
            }
          : undefined;

  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {inFlight ? (
        <span
          role="status"
          className="text-warning-text inline-flex items-center gap-2 text-sm"
          data-testid="stack-deploy-step"
        >
          <span
            aria-hidden
            className="size-2 shrink-0 animate-pulse rounded-full bg-amber-500 motion-reduce:animate-none"
          />
          {tr(stackDeployStepKey(inFlight))}
        </span>
      ) : null}
      {canWrite && blocked ? (
        <Button
          variant="minimal"
          intent="warning"
          nativeButton={false}
          render={<Link href={blocked.href} />}
          data-testid="stack-deploy-blocked"
        >
          <TriangleAlert className="size-4" />
          {blocked.label}
        </Button>
      ) : null}
      {canWrite ? (
        <Button
          variant={newest ? "minimal" : undefined}
          onClick={() => setUploading(true)}
          data-testid="stack-upload"
        >
          <FileUp className="size-4" />
          {tr("stacks.revision.upload.title")}
        </Button>
      ) : null}
      {canWrite && newest ? (
        <Button
          variant={waits ? undefined : "outlined"}
          loading={deploy.loading}
          disabled={Boolean(inFlight) || Boolean(blocked)}
          onClick={() => void deploy.run(props.target, newest)}
          data-testid="stack-deploy"
        >
          {waits ? (
            <Rocket className="size-4" />
          ) : (
            <RotateCw className="size-4" />
          )}
          {waits
            ? tr("stacks.deploys.deploy", { args: [String(newest)] })
            : tr("stacks.deploys.redeploy")}
        </Button>
      ) : null}
      {uploading ? (
        <StackRevisionUploadDialog
          onOpenChange={setUploading}
          projectId={props.target.projectId}
          stackId={props.target.stackId}
          stackName={props.stackName}
        />
      ) : null}
    </div>
  );
};

export default StackDeployButton;
