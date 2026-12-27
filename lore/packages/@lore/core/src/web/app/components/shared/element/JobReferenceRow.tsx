import { useClient, useInject, useQuery } from "alepha/react";

import type { HostJobController } from "../../../../../api/controllers/HostJobController.ts";
import type { HostJobResource } from "../../../../../api/schemas/hostJobResourceSchema.ts";
import { jobHref } from "../../../../../api/schemas/jobHref.ts";
import type { ReferenceState } from "../../../registries/ElementReferenceRegistry.ts";
import { ElementReferenceBatcher } from "./ElementReferenceBatcher.ts";
import ReferenceRowLine from "./ReferenceRowLine.tsx";

export interface JobReferenceRowProps {
  id: string;
  /**
   * Every job the list shows, this one included.
   */
  ids: readonly string[];
  projectId: number;
  projectSlug: string;
  onReferenceClick?: (href: string) => boolean;
}

/**
 * A job in `ReferenceRows` (#Q5992). A job has no `[[...]]` reference, so no
 * module registers it as a kind: jobs are core's, and so is this read,
 * grouped with the other cards' (#Q6433).
 */
const JobReferenceRow = (props: JobReferenceRowProps) => {
  const jobApi = useClient<HostJobController>();
  const batcher = useInject(ElementReferenceBatcher);
  const ids = props.ids.join(",");
  const { data, loading, error } = useQuery<HostJobResource[]>(
    {
      key: ["referenceRows:jobs", props.projectId, ids],
      enabled: props.projectId > 0,
      staleTime: [30, "seconds"],
      handler: () =>
        batcher.loadRows<HostJobResource>(`job:${props.projectId}`, props.ids, {
          fetcher: async (asked: string[]) =>
            (
              await jobApi.listProjectJobs({
                params: { projectId: props.projectId },
                query: {
                  ids: asked.join(","),
                  brief: true,
                  limit: asked.length,
                },
              })
            ).items,
          idOf: (job) => job.id,
          maxIds: JobReferenceRow.MAX_IDS,
        }),
      onError: () => {},
    },
    [jobApi, batcher, props.projectId, ids],
  );
  const job = data?.find((it) => it.id === props.id);

  return (
    <ReferenceRowLine
      kind="job"
      reference={`job ${props.id.slice(0, 8)}`}
      title={job && JobReferenceRow.titleOf(job)}
      href={job && jobHref(props.projectSlug, job)}
      state={
        job && {
          label: job.status.replace("_", " "),
          tone: JobReferenceRow.TONES[job.status],
        }
      }
      progress={
        job?.steps && { completed: job.steps.done, total: job.steps.total }
      }
      loading={!job && loading}
      failed={!job && error !== undefined}
      onReferenceClick={props.onReferenceClick}
    />
  );
};

/**
 * How many ids one read takes: the action's `ids` holds 4000 characters, a
 * job id and its comma 37.
 */
JobReferenceRow.MAX_IDS = 100;

/**
 * The prompt the job ran and what it ran on, else its kind.
 */
JobReferenceRow.titleOf = (job: HostJobResource): string =>
  job.prompt
    ? [job.prompt, ...(job.args ?? []).map((it) => it.reference ?? it.value)]
        .filter(Boolean)
        .join(" · ")
    : job.kind;

JobReferenceRow.TONES = {
  queued: "idle",
  running: "active",
  succeeded: "done",
  failed: "alert",
  cancelled: "idle",
  timed_out: "alert",
} satisfies Record<HostJobResource["status"], ReferenceState["tone"]>;

export default JobReferenceRow;
