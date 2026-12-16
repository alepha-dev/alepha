import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
  useToast,
} from "@alepha/ui";
import type {
  HostJobController,
  ProjectMachineController,
} from "@lore/core/api";
import type { HostJobResource, MachineResource } from "@lore/core/schemas";
import type { I18n } from "@lore/core/web";
import { useAction, useClient, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { ArrowRightLeft } from "lucide-react";

export interface JobMoveMenuProps {
  job: HostJobResource;
  /** The button's size: `lg` in the job page's toolbar, `sm` in the panel. */
  size?: "sm" | "lg";
  className?: string;
  /** Once moved: a refetch of the job. */
  onMoved?: () => unknown;
}

/**
 * Move to… (#Q5293): a queued job sent to another machine of its project,
 * its own or one lent to it, that runs jobs. Each machine says whether it
 * could take the job now: offline, busy in the job's lane, or free, with
 * its queue. Shown only while the job is queued, and never on a job tied to
 * its machine; the server refuses a target that cannot run it, with the
 * reason, and a job that started meanwhile.
 */
const JobMoveMenu = (props: JobMoveMenuProps) => {
  const { tr } = useI18n<I18n, "en">();
  const { job } = props;
  const api = useClient<HostJobController>();
  const machinesApi = useClient<ProjectMachineController>();
  const toaster = useToast();
  const queued = job.status === "queued" && !tiedToMachine(job);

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

  const lane = laneOf(job);
  // A machine whose runners report no lanes runs no job (`summary.jobs`
  // null): the server would refuse it.
  const targets = (machines.data?.items ?? []).filter(
    (it) =>
      it.id !== job.machineId &&
      it.modules.includes("runners") &&
      it.summary?.jobs !== null,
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

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="outlined"
            size={props.size ?? "lg"}
            loading={move.loading}
            className={props.className}
            data-testid="job-move"
          />
        }
      >
        <ArrowRightLeft className="size-4" />
        {tr("jobs.move")}
      </DropdownMenuTrigger>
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

type Lane = "write" | "read" | "chat";

/**
 * The lane a job runs in, as the server sorts it (`HostJobService.laneOf`).
 */
const laneOf = (job: HostJobResource): Lane => {
  if (job.kind !== "agent") return "read";
  if (job.input.lane) return job.input.lane;
  return job.input.source?.mode === "write" ? "write" : "read";
};

/**
 * A job tied to its machine, which the server never moves: a chat's turn,
 * a resumed conversation, a write continued in the worktree it kept.
 */
const tiedToMachine = (job: HostJobResource): boolean =>
  laneOf(job) === "chat" ||
  !!job.input.session?.resume ||
  !!job.input.source?.resume;

export default JobMoveMenu;
