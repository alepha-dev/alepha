import { HOST_JOB_CHANGED, type HostJobStatus } from "@lore/core/schemas";
import { MemberFeedHub, useMemberFeed } from "@lore/core/web";
import { useInject } from "alepha/react";

/**
 * A job's status frame on the member feed (#Q4760).
 */
export interface JobChangedFrame {
  projectId: number;
  machineId?: string;
  jobId: string;
  status: HostJobStatus;
}

/**
 * Job status changes, pushed by the server when they happen (#Q4760),
 * instead of a status poll: `onChange` gets each `job.changed` frame, and
 * `undefined` on a resync, when anything may have moved while the socket
 * was down. A list reads again through the hub it is handed
 * (`hub.refresh(key)`), which waits for a hidden tab to be visible.
 */
export const useJobChanged = (
  onChange: (frame: JobChangedFrame | undefined, hub: MemberFeedHub) => void,
): void => {
  const hub = useInject(MemberFeedHub);
  useMemberFeed<JobChangedFrame>(
    HOST_JOB_CHANGED,
    (frame) => onChange(frame, hub),
    () => onChange(undefined, hub),
  );
};
