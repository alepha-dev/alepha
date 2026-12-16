import { Badge } from "@alepha/ui";
import { AccountPage } from "@alepha/ui/account";
import { DateTimeProvider } from "alepha/datetime";
import { ClientOnly, useClient, useInject, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";

import type { HostJobController } from "../../../../api/controllers/HostJobController.ts";
import type { I18n } from "../../services/I18n.ts";
import { MemberFeedHub } from "../../services/MemberFeedHub.ts";
import { useMemberFeed } from "../shared/useMemberFeed.ts";
import MachineRunnersAgents from "./MachineRunnersAgents.tsx";
import MachineRunnersLanes from "./MachineRunnersLanes.tsx";
import MachineRunnersTools from "./MachineRunnersTools.tsx";
import { machineRunningJobs } from "./machineRunningJobs.ts";
import { useMachine } from "./useMachine.ts";

/**
 * A machine's Runners tab (#Q5091, typed since #Q5300): who its jobs run
 * as and how old the report is, its lanes with the jobs running in each,
 * its agent CLIs with their sign-in and quota, and the other tools on the
 * jobs user's PATH. Everything but the running jobs is the machine's last
 * report, parsed once in `useMachine`; the jobs are Lore's queue, so a job
 * shows even while that report lags. A machine with the module off reports
 * none.
 */
const MachineRunners = () => {
  const { tr } = useI18n<I18n, "en">();
  const router = useRouter();
  const dateTime = useInject(DateTimeProvider);
  const jobsApi = useClient<HostJobController>();
  const { machine, project, runners } = useMachine();
  const jobsKey = ["project-machine-jobs", project?.id, machine?.id];
  const jobs = useQuery(
    {
      enabled: Boolean(machine && project && runners),
      key: jobsKey,
      handler: async () =>
        machine && project
          ? await machineRunningJobs(jobsApi, machine, project)
          : [],
    },
    [jobsApi, machine?.id, machine?.home, project?.id],
  );
  // A job's status is pushed on the member feed: the lanes follow it.
  const feed = useInject(MemberFeedHub);
  useMemberFeed(
    "job.changed",
    () => feed.refresh(jobsKey),
    () => feed.refresh(jobsKey),
  );
  if (!machine) {
    return null;
  }
  if (!runners) {
    return (
      <AccountPage variant="form" className="max-w-5xl gap-4">
        <p
          className="text-muted-foreground text-sm"
          data-testid="machine-runners-empty"
        >
          {tr("machine.runners.empty")}
        </p>
      </AccountPage>
    );
  }
  const tools = runners.tools ?? [];
  const agents = tools.filter((it) => it.kind === "agent");
  const others = tools.filter((it) => it.kind !== "agent");
  const settingsHref =
    machine.can.update && project?.slug
      ? `${router.path("machineSettings", {
          params: { projectSlug: project.slug, machineSlug: machine.slug },
        })}#runners`
      : undefined;
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-8 p-4 md:p-6">
      <div
        className="flex flex-wrap items-center gap-3 text-sm"
        data-testid="machine-runners-header"
      >
        {runners.error ? (
          <span className="text-danger-text">{runners.error}</span>
        ) : (
          <>
            <span>
              {runners.asSelf
                ? tr("machine.runners.runsAsSelf", {
                    args: [runners.user ?? "?"],
                  })
                : tr("machine.runners.runsAs", {
                    args: [runners.user ?? "?"],
                  })}
            </span>
            {runners.asSelf && (
              <Badge
                variant="outline"
                className="text-warning border-warning/40"
                title={tr("machine.runners.asSelf.description")}
                data-testid="machine-runners-as-self"
              >
                {tr("machine.runners.asSelf")}
              </Badge>
            )}
          </>
        )}
        {machine.inventoryAt && (
          <span className="text-muted-foreground ms-auto text-xs">
            <ClientOnly>
              {tr("machine.runners.reportedAt", {
                args: [dateTime.of(machine.inventoryAt).fromNow()],
              })}
            </ClientOnly>
          </span>
        )}
      </div>
      <MachineRunnersLanes
        runners={runners}
        jobs={jobs.data ?? []}
        settingsHref={settingsHref}
      />
      {agents.length > 0 && <MachineRunnersAgents agents={agents} />}
      {others.length > 0 && <MachineRunnersTools tools={others} />}
    </div>
  );
};

export default MachineRunners;
