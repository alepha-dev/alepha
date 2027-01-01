import { Button, cn, CopyButton } from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { z } from "alepha";
import { useClient, useQuery } from "alepha/react";
import { useForm, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { RefreshCw } from "lucide-react";
import { useState } from "react";

import type { StackDeployController } from "../../../../../api/controllers/StackDeployController.ts";
import type { StackTarget } from "./stackTarget.ts";

export interface StackServiceLogsProps {
  target: StackTarget;
  /** Absent while the machine is being asked. */
  request?: string;
  /** Why it could not be asked. */
  error?: string;
  /** How many replicas the service runs: past one, a filter by replica. */
  replicas?: number;
  /** The replica read, or undefined for every replica's lines. */
  replica?: number;
  onReplica?: (replica: number | undefined) => void;
  onRefresh?: () => void;
}

/**
 * The answer to one logs request: re-read every two seconds until the machine
 * has uploaded the lines or said why it could not, then the poll stops.
 */
const StackServiceLogs = (props: StackServiceLogsProps) => {
  const { tr } = useI18n();
  const api = useClient<StackDeployController>();
  const { request } = props;
  // Whether the answer is still to come: what the poll reads.
  const [polling, setPolling] = useState(true);
  const { data } = useQuery(
    {
      enabled: Boolean(request),
      key: ["stack-logs", props.target.projectId, request],
      // The poll, and it stops itself once the answer is in. `runEvery` skips
      // its ticks in a hidden tab.
      runEvery: request && polling ? [2, "seconds"] : undefined,
      handler: async () =>
        request
          ? await api.readStackLogs({ params: { ...props.target, request } })
          : undefined,
    },
    // `runEvery` is read on each render, so `polling` stays out of the deps.
    [request],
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

  const form = useForm({
    schema: z.object({ search: z.string() }),
    initialValues: { search: "" },
    handler: () => {},
  });
  const search = (useFormValues(form).search ?? "").toLowerCase();
  const answered = request && data?.status === "done" ? data.lines : undefined;
  const lines = answered?.filter((it) => it.raw.toLowerCase().includes(search));
  // Every replica's lines are told apart by the prefix only `raw` carries.
  const mixed = (props.replicas ?? 0) > 1 && props.replica === undefined;

  const said = props.error
    ? tr("stacks.logs.failed", { args: [props.error] })
    : !request || !settled
      ? tr("stacks.logs.waiting")
      : data?.status !== "done"
        ? tr("stacks.logs.failed", {
            args: [data?.reason ?? data?.status ?? ""],
          })
        : lines?.length
          ? undefined
          : answered?.length
            ? tr("stacks.logs.noMatch")
            : tr("stacks.logs.empty");

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      data-testid="stack-service-logs"
    >
      <div className="flex flex-none items-center gap-1 border-t py-2 ps-4 pe-3">
        <div className="min-w-0 flex-1" data-testid="stack-logs-search">
          <Control
            input={form.input.search}
            label=""
            placeholder={tr("stacks.logs.filter")}
            inputProps={{ "aria-label": tr("stacks.logs.filter") }}
          />
        </div>
        <Button
          variant="minimal"
          size="icon-sm"
          aria-label={tr("stacks.logs.refresh")}
          loading={!props.error && (!request || !settled)}
          onClick={() => props.onRefresh?.()}
          data-testid="stack-logs-refresh"
        >
          <RefreshCw className="size-3.5" />
        </Button>
        <CopyButton
          variant="minimal"
          label={tr("stacks.logs.copy")}
          tooltip
          disabled={!lines?.length}
          value={(lines ?? []).map((it) => it.raw).join("\n")}
        />
      </div>
      {(props.replicas ?? 0) > 1 && props.onReplica ? (
        <div
          className="flex flex-none flex-wrap gap-1 px-4 pb-2"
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
      <div
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scroll region must take focus for the keyboard to scroll it (WCAG 2.1.1); the lint rule does not know scroll containers
        tabIndex={0}
        className="bg-background focus-visible:ring-ring/50 min-h-0 flex-1 overflow-y-auto border-t py-2 font-mono text-xs outline-none focus-visible:ring-[3px] focus-visible:ring-inset"
      >
        {said ? (
          <p className="text-muted-foreground px-4 py-1 font-sans text-sm">
            {said}
          </p>
        ) : (
          lines?.map((line, index) => (
            <div
              // Lines repeat, and the list is replaced whole, never edited.
              key={index}
              className={cn(
                "flex gap-2.5 px-4 py-px",
                /^(error|fatal)$/i.test(line.level ?? "") && "text-danger-text",
                /^warn/i.test(line.level ?? "") && "text-warning-text",
              )}
            >
              {line.at && line.text && !mixed ? (
                <>
                  <span className="text-muted-foreground flex-none">
                    {line.at.slice(11, 19)}
                  </span>
                  <span className="min-w-0 break-words whitespace-pre-wrap">
                    {line.text}
                  </span>
                </>
              ) : (
                <span className="min-w-0 break-words whitespace-pre-wrap">
                  {line.raw}
                </span>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
};

export default StackServiceLogs;
