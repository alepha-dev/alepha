import {
  Badge,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  TimeAgo,
} from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";

import type { StackTarget } from "./stackTarget.ts";
import { useStackDeployments } from "./useStackDeployments.ts";

export interface StackDeploysTabProps {
  target: StackTarget;
}

/**
 * The environment's deploy log, newest first, each with what Bay reported it
 * changed, followed while one runs. Deploy itself is the
 * page's main verb, in its plate (`StackDeployButton`, #Q4808).
 */
const StackDeploysTab = (props: StackDeploysTabProps) => {
  const { tr } = useI18n();
  const { items } = useStackDeployments(props.target);

  return (
    <Card data-testid="stack-deploys">
      <CardHeader>
        <CardTitle className="text-base">
          {tr("stacks.deploys.title")}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col divide-y text-sm">
        {items.length === 0 ? (
          <p className="text-muted-foreground">{tr("stacks.deploys.none")}</p>
        ) : null}
        {items.map((row) => {
          const plan = row.plan
            ? (JSON.parse(row.plan) as {
                created?: string[];
                changed?: string[];
                removed?: string[];
              })
            : undefined;
          return (
            <div
              key={row.id}
              className="flex flex-wrap items-center gap-3 py-2"
              data-testid="stack-deploy-row"
            >
              <Badge
                variant={
                  row.status === "failed"
                    ? "destructive"
                    : row.status === "succeeded"
                      ? "default"
                      : "outline"
                }
              >
                {row.status}
              </Badge>
              <span>
                {tr("stacks.revision.number", { args: [String(row.revision)] })}
              </span>
              <span className="text-muted-foreground">
                <TimeAgo value={row.createdAt} />
              </span>
              {plan ? (
                <span className="text-muted-foreground">
                  {tr("stacks.deploys.plan", {
                    args: [
                      String(plan.created?.length ?? 0),
                      String(plan.changed?.length ?? 0),
                      String(plan.removed?.length ?? 0),
                    ],
                  })}
                </span>
              ) : null}
              {row.step && row.status === "running" ? (
                <span className="text-muted-foreground">{row.step}</span>
              ) : null}
              {row.error ? (
                <span className="text-danger-text">{row.error}</span>
              ) : null}
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
};

export default StackDeploysTab;
