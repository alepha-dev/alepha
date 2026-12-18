import { Tooltip, TooltipContent, TooltipTrigger } from "@alepha/ui";
import { CommitLink } from "@lore/core/web";

import type { QuestCommit } from "../../../../../api/schemas/questCommitSchema.ts";

export interface QuestViewRailCommitProps {
  commit: QuestCommit;
}

/**
 * A quest's one commit on the rail: the short sha, linked when the project
 * names its repository, and its message as a tooltip.
 */
const QuestViewRailCommit = (props: QuestViewRailCommitProps) => {
  // Linked or not, and why it carries no icon, is `CommitLink`'s to decide,
  // shared with both artifact views (#Q2336).
  const sha = <CommitLink sha={props.commit.sha} repo={props.commit.repo} />;

  // `quest_commit_add` accepts a bare sha, so a tooltip with nothing in it is
  // a real case rather than a defensive one.
  if (!props.commit.message) {
    return <span>{sha}</span>;
  }

  return (
    <Tooltip>
      <TooltipTrigger render={<span>{sha}</span>} />
      <TooltipContent className="max-w-xs text-left">
        {props.commit.message}
      </TooltipContent>
    </Tooltip>
  );
};

export default QuestViewRailCommit;
