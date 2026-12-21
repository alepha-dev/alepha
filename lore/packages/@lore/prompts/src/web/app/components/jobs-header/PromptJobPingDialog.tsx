import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Skeleton,
} from "@alepha/ui";
import type { ProjectChannelController } from "@lore/core/api";
import type { HostJobResource } from "@lore/core/schemas";
import {
  currentProjectAtom,
  SubscriptionBellForm,
  type SubscriptionBellPick,
  useRank,
} from "@lore/core/web";
import {
  useAction,
  useAlepha,
  useClient,
  useQuery,
  useStore,
} from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import type { JobPingController } from "../../../../api/controllers/JobPingController.ts";
import type { JobPingResource } from "../../../../api/schemas/jobPingResourceSchema.ts";
import { jobInFlight } from "../host-jobs/jobStatusIcon.ts";
import { JOB_HEADER_STATUS, jobArgsText } from "./jobsHeaderText.ts";

export interface PromptJobPingDialogProps {
  /**
   * The job as the list last read it: once it ended, the dialog says so and
   * offers nothing to save.
   */
  job: HostJobResource;
  title: string;
  /**
   * The member's ping on it, when they asked already.
   */
  ping?: JobPingResource;
  /**
   * Whether `ping` is still being read: absent does not mean none yet.
   */
  loading?: boolean;
  onClose: () => void;
}

/**
 * A project channel in the Channels select: `channel:<id>`, as the bell's.
 */
const CHANNEL_PREFIX = "channel:";

/**
 * "Notify me when it's done" on one job of the Jobs popover (#Q5897): the
 * bell's own form, Inbox picked first, the project's channels for a member
 * who manages its notifications. Said once, whatever the job's outcome.
 */
const PromptJobPingDialog = (props: PromptJobPingDialogProps) => {
  const { tr } = useI18n();
  const alepha = useAlepha();
  const api = useClient<JobPingController>();
  const channelApi = useClient<ProjectChannelController>();
  const [project] = useStore(currentProjectAtom);
  const { can } = useRank();
  const projectId = project?.id ?? 0;
  const manage = can("subscription:manage");
  const ended = !jobInFlight(props.job.status);

  const channels = useQuery(
    {
      key: ["project-channels", projectId],
      enabled: !!project && manage,
      handler: ({ signal }) =>
        channelApi.listProjectChannels(
          { params: { projectId } },
          { request: { signal } },
        ),
      onError: () => {},
    },
    [channelApi, projectId, manage],
  );
  const routable = manage
    ? (channels.data?.items ?? []).filter((it) => !it.builtIn)
    : [];
  // The form reads what it starts from once: drawn before both reads ended,
  // it lost a pick, or offered Inbox over the channels saved.
  const loading =
    props.loading || (!!project && manage && !channels.data && !channels.error);

  const save = useAction<[pick: SubscriptionBellPick], void>(
    {
      handler: async (_context, pick) => {
        if (pick.channels.includes("push")) {
          await alepha.events.emit("lore:push:wanted", {});
        }
        await api.setJobPing({
          params: { projectId, jobId: props.job.id },
          body: {
            channels: (["inapp", "push", "email"] as const).filter((it) =>
              pick.channels.includes(it),
            ),
            projectChannelIds: pick.channels
              .filter((it) => it.startsWith(CHANNEL_PREFIX))
              .map((it) => it.slice(CHANNEL_PREFIX.length)),
          },
        });
        props.onClose();
      },
      invalidates: [["job-pings", projectId]],
    },
    [api, projectId, props.job.id, props.onClose],
  );

  const args = jobArgsText(props.job);
  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <DialogContent data-testid="job-ping-dialog">
        <DialogHeader>
          <DialogTitle>{tr("jobs.ping.label")}</DialogTitle>
          <DialogDescription>
            {args ? `${props.title} ${args}` : props.title}
          </DialogDescription>
        </DialogHeader>
        {ended ? (
          <>
            <p className="text-sm" data-testid="job-ping-ended">
              {tr("jobs.ping.ended", {
                args: [tr(JOB_HEADER_STATUS[props.job.status])],
              })}
            </p>
            <DialogFooter>
              <Button variant="outlined" onClick={props.onClose}>
                {tr("jobs.ping.close")}
              </Button>
            </DialogFooter>
          </>
        ) : loading ? (
          <Skeleton className="h-24 w-full" data-testid="job-ping-loading" />
        ) : (
          <SubscriptionBellForm
            initial={{
              channels: props.ping
                ? [
                    ...props.ping.channels,
                    ...props.ping.projectChannelIds.map(
                      (id) => `${CHANNEL_PREFIX}${id}`,
                    ),
                  ]
                : ["inapp"],
              events: ["done"],
              from: "all",
            }}
            channels={[
              { value: "inapp", label: tr("notifications.channel.inapp") },
              { value: "push", label: tr("notifications.channel.push") },
              { value: "email", label: tr("notifications.channel.email") },
              ...routable.map((it) => ({
                value: `${CHANNEL_PREFIX}${it.id}`,
                label: it.name,
              })),
            ]}
            events={[{ value: "done", label: tr("jobs.ping.label") }]}
            on={!!props.ping}
            busy={save.loading}
            onSave={(pick) => void save.run(pick)}
            onCancel={props.onClose}
          />
        )}
      </DialogContent>
    </Dialog>
  );
};

export default PromptJobPingDialog;
