import type { HostJobController } from "@lore/core/api";
import {
  AgentTranscript,
  HOST_JOB_SAFETY_POLL_MS,
  HOST_JOB_TERMINAL,
} from "@lore/core/schemas";
import { useClient, useQuery } from "alepha/react";
import { useId, useMemo, useRef, useState } from "react";

import { jobInFlight } from "./jobStatusIcon.ts";
import { useJobChanged } from "./useJobChanged.ts";

/**
 * One job as a page reads it (#Q4515): its row when its status changes
 * (#Q4760, pushed on the member feed, with a slow safety poll), and its log
 * by byte offsets every 2 s, asking only for what lies past what is held,
 * until the job ends; neither in a hidden tab. A log is not pushed: a
 * status frame cannot say a line arrived. The job page and the side panel are two views of this one
 * reader, never two implementations. Off (`enabled: false`), nothing is
 * read: the side panel closed.
 */
export const useJobReader = (
  jobId: string | undefined,
  options: { enabled?: boolean } = {},
) => {
  const api = useClient<HostJobController>();
  const enabled = (options.enabled ?? true) && !!jobId;
  // Keyed by the job it holds, so moving to another job starts it empty.
  const [held, setLog] = useState({ jobId, stdout: "", stderr: "" });
  const log = held.jobId === jobId ? held : { stdout: "", stderr: "" };
  // Keyed by its job too: a job just opened is live until its log says not.
  const [liveOf, setLiveOf] = useState({ jobId, live: true });
  // How far the held log goes: a reader turned off and on again (the panel
  // closed and reopened on the same job) resumes there rather than
  // appending the whole log a second time.
  const read = useRef<{
    jobId?: string;
    next: { stdout: number; stderr: number };
  }>({ next: { stdout: 0, stderr: 0 } });
  const live = liveOf.jobId === jobId ? liveOf.live : true;

  const job = useQuery(
    {
      enabled,
      key: ["host-job", jobId],
      keepPreviousData: true,
      runEvery: enabled && live ? HOST_JOB_SAFETY_POLL_MS : undefined,
      handler: async () => api.getJob({ params: { jobId: jobId as string } }),
    },
    [jobId, live, enabled],
  );
  // Its status moved, or the feed reconnected: the row again, and the log
  // once more, whose answer says whether it is still live (so a job that
  // ended stops its poll after one last read).
  useJobChanged((frame, hub) => {
    if (!enabled || (frame && frame.jobId !== jobId)) return;
    hub.refresh(["host-job", jobId]);
    if (frame && HOST_JOB_TERMINAL.includes(frame.status)) {
      hub.refresh(["host-job-log", jobId]);
    }
  });

  // The log, read through `useQuery` like every poll (#Q3860): each read
  // asks for what lies past the bytes held, every 2 s while the job is live,
  // never in a hidden tab (`runEvery`), and a failed read is retried at the
  // next tick rather than ending the poll. Keyed per reader (and on), so a
  // reader that comes back resumes at once from what it holds.
  const reader = useId();
  useQuery(
    {
      enabled,
      key: ["host-job-log", jobId, reader, enabled],
      runEvery: enabled && live ? 2000 : undefined,
      handler: async ({ signal }) => {
        const id = jobId as string;
        for (;;) {
          if (signal?.aborted) break;
          const from =
            read.current.jobId === id
              ? read.current.next
              : { stdout: 0, stderr: 0 };
          const part = await api.getJobLog(
            {
              params: { jobId: id },
              query: from,
            },
            {
              rules: {
                "ui.repeated-action": {
                  enabled: false,
                  reason:
                    "chunked log draining reads 1 MB slices back-to-back to stay under response.too-large (#Q5494, #Q5626)",
                },
              },
            },
          );
          if (signal?.aborted) break;
          // Two reads can be in flight from the same offset (StrictMode runs
          // a dev server's effects twice, a refresh lands on a tick): the
          // first answer moves what is held, and a later one that started
          // from an older offset is dropped rather than appended again
          // (#Q4732).
          const held =
            read.current.jobId === id
              ? read.current.next
              : { stdout: 0, stderr: 0 };
          if (held.stdout !== from.stdout || held.stderr !== from.stderr) {
            return held;
          }
          read.current = { jobId: id, next: part.next };
          if (part.stdout || part.stderr) {
            setLog((current) =>
              current.jobId === id
                ? {
                    jobId: id,
                    stdout: current.stdout + part.stdout,
                    stderr: current.stderr + part.stderr,
                  }
                : { jobId: id, stdout: part.stdout, stderr: part.stderr },
            );
          }
          // Drain remaining chunks immediately without waiting for the 2 s
          // poll interval, even for finished archived jobs (#Q5494). Wait
          // until the drain finishes before flipping `live` so `[..., live]`
          // does not abort the in-flight drain mid-way.
          const advanced =
            part.next.stdout > from.stdout || part.next.stderr > from.stderr;
          if (!part.more || !advanced) {
            setLiveOf({ jobId: id, live: part.live });
            return part.next;
          }
        }
        return read.current.next;
      },
      onError: () => {},
    },
    [api, jobId, enabled, live],
  );

  const row = job.data?.id === jobId ? job.data : undefined;
  const transcript = useMemo(
    () => AgentTranscript.parse(log.stdout, row?.input.agent),
    [log.stdout, row?.input.agent],
  );
  const inFlight = row ? jobInFlight(row.status) : true;

  return { job, row, log, live, transcript, inFlight };
};
