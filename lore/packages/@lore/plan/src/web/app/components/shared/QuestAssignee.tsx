import { currentProjectAtom } from "@lore/core/web";
import { useStore } from "alepha/react";
import type { ReactNode } from "react";

import type { QuestResource } from "../../../../api/schemas/questResourceSchema.ts";
import QuestAssigneeAgent from "./QuestAssigneeAgent.tsx";

export interface QuestAssigneeProps {
  quest: Pick<
    QuestResource,
    "acceptedBy" | "agentJobId" | "agentName" | "agentBot"
  > & {
    /**
     * The quest the card is opened from, marked among the job's steps.
     */
    shortId?: number;
  };
  /**
   * The member's avatar, as the surface draws it: a chip with its card in
   * the table, a bare avatar on a card. Absent, nobody holds the quest.
   */
  member?: ReactNode;
  /**
   * The member's name, for the agent's tooltip.
   */
  memberName?: string;
  /**
   * The agent avatar's size classes, the member avatar's own size.
   */
  size?: string;
  /**
   * Off: the agent avatar is not a link, for a surface that is a link
   * itself (a kanban card), where an anchor inside an anchor is invalid.
   */
  link?: boolean;
}

/**
 * Who holds a quest (#Q4353), the one way every surface draws it: the
 * member who took it and, while an agent job works it for them, the job's
 * agent overlapped in front, the way a forge draws a commit's co-authors.
 * The agent is the bot the job runs as, its sprite and its name (#E251), else
 * its CLI's icon (the robot when unknown), and links to the job.
 *
 * Since #Q4410 it does not pulse: hovering it opens a card naming the agent,
 * the job, the member it works for and the job's state, read from the job
 * for a reader who may see it (`machine:read`). Once the job has ended, the
 * quest still shows it until it goes back to To do, so the avatar turns grey
 * and the card says that this is expected.
 */
const QuestAssignee = (props: QuestAssigneeProps) => {
  const [project] = useStore(currentProjectAtom);
  const jobId = props.quest.agentJobId;
  if (!jobId || !project) return <>{props.member ?? null}</>;
  return <QuestAssigneeAgent {...props} jobId={jobId} project={project} />;
};

export default QuestAssignee;
