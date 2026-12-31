import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useToast,
} from "@alepha/ui";
import type {
  HostJobController,
  ProjectMachineController,
} from "@lore/core/api";
import type { HostJobResource, MachineResource } from "@lore/core/schemas";
import { useAction, useClient, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { ArrowRightLeft } from "lucide-react";

import type { PromptController } from "../../../../api/controllers/PromptController.ts";
import { laneOf, tiedToMachine } from "./jobLane.ts";

export interface JobMoveMenuProps {
  job: HostJobResource;
  /**
   * The labelled button's size, `sm` in a card. Without it the trigger is
   * an icon-only minimal button with a "Move to…" tooltip, as the job's
   * top bar draws its controls (#Q5813).
   */
  size?: "sm" | "lg";
  className?: string;
  /** Once moved: a refetch of the job. */
  onMoved?: () => unknown;
}

/**
 * Move to… (#Q5293): a queued job, or one its machine has not picked up
 * (#Q6536), sent to another machine of its project, its own or one lent to
 * it, that runs jobs. Each machine says whether it
 * could take the job now: offline, busy in the job's lane, or free, with
 * its queue. Shown only while the job waits, and never on a job tied to
 * its machine; the server refuses a target that cannot run it, with the
 * reason, and a job that started meanwhile.
 *
 * In the job's top bar the trigger is the ⇄ icon alone, named and
 * tooltipped "Move to…" (#Q5813); a card that sizes it keeps the label.
 */
const JobMoveMenu = (props: JobMoveMenuProps) => {
  const { tr } = useI18n();
  const { job } = props;
  const api = useClient<HostJobController>();
  const machinesApi = useClient<ProjectMachineController>();
  const toaster = useToast();
  const queued =
    (job.status === "queued" || Boolean(job.awaitsMachine)) &&
    !tiedToMachine(job);

  const machines = useQuery(
    {
      enabled: queued,
      key: ["project-machines", job.projectId, "move"],
      handler: () =>
        machinesApi.listMachines({ params: { projectId: job.projectId } }),
      onError: () => {},
    },
    [machinesApi, job.projectId, queued],
  );

  // Which machines can run it (#Q6755): those that cannot, by its lane and
  // its agent, are not offered. Unread, every machine is, and the server
  // refuses a target that cannot run it.
  const lane = laneOf(job);
  const promptsApi = useClient<PromptController>();
  const fits = useQuery(
    {
      enabled: queued,
      key: [
        "prompt-hosts",
        job.projectId,
        lane,
        job.input.agent ?? "",
        job.input.agentAccount?.name ?? "",
      ],
      handler: () =>
        promptsApi.listPromptHosts({
          params: { projectId: job.projectId },
          query: {
            lane,
            ...(job.input.agentAccount
              ? { agentAccount: job.input.agentAccount.name }
              : job.input.agent
                ? { agent: job.input.agent }
                : {}),
          },
        }),
      onError: () => {},
    },
    [
      promptsApi,
      job.projectId,
      queued,
      lane,
      job.input.agent,
      job.input.agentAccount?.name,
    ],
  );
  const refused = new Set(
    (fits.data?.items ?? []).filter((it) => it.refusal).map((it) => it.host),
  );

  const move = useAction<[MachineResource], void>(
    {
      handler: async (_ctx, machine) => {
        await api.moveJob({
          params: { jobId: job.id },
          body: { machineId: machine.id },
        });
        toaster.success(tr("jobs.move.done", { args: [machine.slug] }));
        await props.onMoved?.();
      },
    },
    [api, job.id],
  );

  if (!queued) return null;

  // A machine whose runners report no lanes runs no job (`summary.jobs`
  // null): the server would refuse it.
  const targets = (machines.data?.items ?? []).filter(
    (it) =>
      it.id !== job.machineId &&
      it.modules.includes("runners") &&
      it.summary?.jobs !== null &&
      !refused.has(it.slug),
  );
  const stateOf = (machine: MachineResource): string => {
    if (!machine.online) return tr("jobs.move.offline");
    const jobs = machine.summary?.jobs;
    if (!jobs) return "";
    const busy = jobs.running[lane] >= Math.max(1, jobs.width[lane]);
    const state = tr(busy ? "jobs.move.busy" : "jobs.move.free");
    return jobs.queued > 0
      ? `${state} · ${tr("jobs.move.queued", { args: [String(jobs.queued)] })}`
      : state;
  };

  const label = tr("jobs.move");
  return (
    <DropdownMenu>
      {props.size ? (
        <DropdownMenuTrigger
          render={
            <Button
              type="button"
              variant="outlined"
              size={props.size}
              loading={move.loading}
              className={props.className}
              data-testid="job-move"
            />
          }
        >
          <ArrowRightLeft className="size-4" />
          {label}
        </DropdownMenuTrigger>
      ) : (
        <Tooltip>
          <TooltipTrigger
            render={
              <DropdownMenuTrigger
                render={
                  <Button
                    type="button"
                    variant="minimal"
                    size="icon-sm"
                    loading={move.loading}
                    aria-label={label}
                    className={props.className}
                    data-testid="job-move"
                  />
                }
              />
            }
          >
            <ArrowRightLeft className="size-4" />
          </TooltipTrigger>
          <TooltipContent>{label}</TooltipContent>
        </Tooltip>
      )}
      <DropdownMenuContent align="end" data-testid="job-move-menu">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{tr("jobs.move.label")}</DropdownMenuLabel>
          {targets.length === 0 && (
            <DropdownMenuItem disabled data-testid="job-move-none">
              {machines.loading
                ? tr("jobs.move.loading")
                : machines.error
                  ? tr("jobs.move.error")
                  : tr("jobs.move.none")}
            </DropdownMenuItem>
          )}
          {targets.map((machine) => {
            const state = stateOf(machine);
            return (
              <DropdownMenuItem
                key={machine.id}
                onClick={() => void move.run(machine)}
                data-testid="job-move-target"
                data-machine={machine.slug}
              >
                <span className="flex min-w-0 flex-1 items-baseline gap-2">
                  <span className="truncate font-medium">{machine.slug}</span>
                  {machine.label && (
                    <span className="text-muted-foreground truncate text-xs">
                      {machine.label}
                    </span>
                  )}
                </span>
                {state && (
                  <span
                    className="text-muted-foreground ms-4 shrink-0 text-xs"
                    data-testid="job-move-state"
                  >
                    {state}
                  </span>
                )}
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

export default JobMoveMenu;
