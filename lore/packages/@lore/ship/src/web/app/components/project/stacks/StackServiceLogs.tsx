import { Button, Card, CardContent, CardHeader, CardTitle } from "@alepha/ui";
import { useClient, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useState } from "react";

import type { StackDeployController } from "../../../../../api/controllers/StackDeployController.ts";
import type { StackTarget } from "./stackTarget.ts";

export interface StackServiceLogsProps {
  target: StackTarget;
  service: string;
  request: string;
  /** How many replicas the service runs: past one, a filter by replica. */
  replicas?: number;
  /** The replica read, or undefined for every replica's lines. */
  replica?: number;
  onReplica?: (replica: number | undefined) => void;
  onClose: () => void;
}

/**
 * The answer to one logs request: re-read every two seconds until the machine
 * has uploaded the lines or said why it could not, then the poll stops.
 */
const StackServiceLogs = (props: StackServiceLogsProps) => {
  const { tr } = useI18n();
  const api = useClient<StackDeployController>();
  // Whether the answer is still to come: what the poll reads.
  const [polling, setPolling] = useState(true);
  const { data } = useQuery(
    {
      key: ["stack-logs", props.target.projectId, props.request],
      // The poll, and it stops itself once the answer is in. `runEvery` skips
      // its ticks in a hidden tab.
      runEvery: polling ? [2, "seconds"] : undefined,
      handler: async () =>
        await api.readStackLogs({
          params: { ...props.target, request: props.request },
        }),
    },
    // `runEvery` is read on each render, so `polling` stays out of the deps.
    [props.request],
  );

  const settled =
    data?.status === "done" ||
    data?.status === "failed" ||
    data?.status === "expired";
  // Set from the answer on screen, which is the current request's own: the
  // next request (another replica) has none yet, so it is polled at once.
  if (polling === settled) {
    setPolling(!settled);
  }

  return (
    <Card data-testid="stack-service-logs">
      <CardHeader className="flex flex-row items-center justify-between">
        <CardTitle className="text-base">
          {tr("stacks.logs.title", { args: [props.service] })}
        </CardTitle>
        <Button size="sm" variant="minimal" onClick={props.onClose}>
          {tr("stacks.logs.close")}
        </Button>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {(props.replicas ?? 0) > 1 && props.onReplica ? (
          <div
            className="flex flex-wrap gap-1"
            data-testid="stack-logs-replicas"
          >
            {[
              undefined,
              ...Array.from({ length: props.replicas ?? 0 }, (_, i) => i + 1),
            ].map((replica) => (
              <Button
                key={replica ?? "all"}
                size="sm"
                variant={props.replica === replica ? "outlined" : "minimal"}
                aria-pressed={props.replica === replica}
                data-testid={`stack-logs-replica-${replica ?? "all"}`}
                onClick={() => props.onReplica?.(replica)}
              >
                {replica === undefined
                  ? tr("stacks.logs.replica.all")
                  : `#${replica}`}
              </Button>
            ))}
          </div>
        ) : null}
        {!settled ? (
          <p className="text-muted-foreground text-sm">
            {tr("stacks.logs.waiting")}
          </p>
        ) : data?.status !== "done" ? (
          <p className="text-muted-foreground text-sm">
            {tr("stacks.logs.failed", {
              args: [data?.reason ?? data?.status ?? ""],
            })}
          </p>
        ) : (data.lines ?? []).length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {tr("stacks.logs.empty")}
          </p>
        ) : (
          <pre className="max-h-96 overflow-auto font-mono text-xs whitespace-pre-wrap">
            {(data.lines ?? []).map((line) => line.raw).join("\n")}
          </pre>
        )}
      </CardContent>
    </Card>
  );
};

export default StackServiceLogs;
