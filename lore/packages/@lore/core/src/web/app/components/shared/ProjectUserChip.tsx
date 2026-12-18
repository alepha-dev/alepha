import { UserAvatar, cn } from "@alepha/ui";
import type { ReactNode } from "react";

import { ProjectUserCard } from "./ProjectUserCard.tsx";
import type { ProjectUser } from "./useProjectUsers.ts";

export interface ProjectUserChipProps {
  /**
   * The member, from `useProjectUsers`. Absent draws `fallback` as plain
   * text: there is nobody to show a card for.
   */
  user?: ProjectUser;
  /**
   * What stands in for a person who is not a member to show: "System", a
   * former member, a dash.
   */
  fallback?: ReactNode;
  /**
   * A line under the rank in the card, such as when they took the quest.
   */
  detail?: ReactNode;
  /**
   * The avatar's size classes. Defaults to `size-6`, a table row's.
   */
  className?: string;
}

/**
 * A person in a list (#Q3829, #Q5616): their avatar, which always exists since
 * it falls back to two generated initials, and on click or keyboard activation
 * the standard {@link ProjectUserCard} popover.
 *
 * Calls `stopPropagation` on click so clicking an assignee avatar inside a
 * clickable table row opens the card without navigating away.
 */
export const ProjectUserChip = (props: ProjectUserChipProps) => {
  const user = props.user;
  if (!user) {
    return (
      <span className="text-muted-foreground text-sm">{props.fallback}</span>
    );
  }

  return (
    <ProjectUserCard
      user={user}
      detail={props.detail}
      side="top"
      align="center"
      stopPropagation
      iconOnly
      triggerTestId="project-user-chip"
      triggerClassName="shrink-0 rounded-full"
    >
      <UserAvatar
        public
        user={user}
        alt=""
        className={cn("size-6", props.className)}
      />
    </ProjectUserCard>
  );
};
