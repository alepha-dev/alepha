import { UserAvatar } from "@alepha/ui";
import { displayName, type ProjectUser } from "@lore/core/web";
import type { ReactNode } from "react";

/**
 * One choice of an Assigned filter.
 */
export interface AssigneeFilterItem {
  value: string;
  label: string;
  icon?: ReactNode;
}

/**
 * The choices of the Assigned filter, shared by the quest list (#Q4820)
 * and the board (#Q4823) so both read the same words in the same order:
 * You, Nobody, An agent, then every other member by name with their
 * avatar, valued by user id. "You" is already the reader, so the reader is
 * not listed twice.
 */
export const assigneeFilterItems = (
  users: ProjectUser[],
  me: string | undefined,
  tr: (
    key:
      | "board.filter.assignee.me"
      | "board.filter.assignee.none"
      | "board.filter.assignee.agent",
  ) => string,
): AssigneeFilterItem[] => [
  { value: "me", label: tr("board.filter.assignee.me") },
  { value: "none", label: tr("board.filter.assignee.none") },
  // The quests an agent job is working now (#Q4350, #Q4353).
  { value: "agent", label: tr("board.filter.assignee.agent") },
  ...users
    .filter((user) => user.id !== me)
    .map((user) => ({
      value: user.id,
      label: String(displayName(user, user.id)),
      icon: <UserAvatar public user={user} className="size-5" alt="" />,
    }))
    .sort((a, b) => a.label.localeCompare(b.label)),
];

/**
 * Whether a quest matches an Assigned filter value, the way `getQuests`
 * reads it server-side: `me` and a member's id on the assignee, started or
 * not (#E196); `none` on no assignee; `agent` on a running job.
 */
export const matchesAssignee = (
  quest: { acceptedBy?: string; agentJobId?: string },
  value: string,
  me: string | undefined,
): boolean => {
  if (value === "none") return !quest.acceptedBy;
  if (value === "agent") return !!quest.agentJobId;
  if (value === "me") return !!me && quest.acceptedBy === me;
  return quest.acceptedBy === value;
};
