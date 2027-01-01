import "@alepha/ui/view.css";
import { LoreView, useLoreRead } from "@lore/core/view";
import { useMcpApp } from "alepha/mcp/view";
import { useRef } from "react";

import JobCardContent from "./JobCardContent.tsx";
import { jobTitle } from "./jobCardText.ts";
import { type FollowedJob, JobFollower } from "./JobFollower.ts";

/**
 * What `prompt_run` and `agent_run` answer, as far as the card reads it: the
 * ids and the page. The host keeps it, so nothing of it is a state.
 */
export interface StartedJob {
  jobId?: string;
  /**
   * The running job this run waits behind, when it started none.
   */
  queuedBehind?: string;
  url?: string;
}

/**
 * The view of `prompt_run` and `agent_run` (#Q6825, #E275): the job a person
 * started from a conversation, followed where they started it, until its work
 * has ended.
 */
const JobCard = () => {
  const app = useMcpApp();
  const started = app.result?.structuredContent as StartedJob | undefined;
  const follower = useRef(new JobFollower());
  const read = useLoreRead<StartedJob, FollowedJob>({
    read: (call, result) =>
      follower.current.read(call, result.jobId ?? result.queuedBehind),
    pace: (followed) => follower.current.pace(followed),
  });
  return (
    <LoreView read={read}>
      {(followed) => (
        <JobCardContent
          followed={followed}
          title={jobTitle(followed.job, app.input)}
          behind={!started?.jobId}
          url={started?.url}
          refresh={read.refresh}
        />
      )}
    </LoreView>
  );
};

export default JobCard;
