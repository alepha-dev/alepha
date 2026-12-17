import {
  CircleCheck,
  CircleDashed,
  Flame,
  Hand,
  Hourglass,
  Inbox,
  type LucideIcon,
  MessageCircleQuestion,
  Rocket,
  UserRound,
} from "lucide-react";

import type {
  QuestPresetKey,
  QuestPresetQuery,
} from "../../../../api/schemas/questPresets.ts";
import type { QuestStatus } from "../../../../api/schemas/questResourceSchema.ts";

/**
 * One empty tag list, so the filter's options keep their identity while the
 * tags load.
 */
export const NO_TAGS: string[] = [];

/**
 * The presets the rail offers, in its order: the reader's own and what needs
 * them first, then the project's slices, divided by a rule.
 */
export const QUEST_TABLE_PRESETS: Array<{
  key: QuestPresetKey;
  icon: LucideIcon;
  group: "primary" | "secondary";
  tone?: "danger";
  /**
   * No badge: a number of finished quests asks nothing of the reader.
   */
  quiet?: boolean;
}> = [
  { key: "mine", icon: UserRound, group: "primary" },
  { key: "urgent", icon: Flame, group: "primary", tone: "danger" },
  { key: "open", icon: Inbox, group: "primary" },
  { key: "draft", icon: CircleDashed, group: "primary" },
  { key: "done", icon: CircleCheck, group: "primary", quiet: true },
  {
    key: "asks",
    icon: MessageCircleQuestion,
    group: "secondary",
    tone: "danger",
  },
  { key: "human", icon: Hand, group: "secondary" },
  { key: "stale", icon: Hourglass, group: "secondary" },
  { key: "next", icon: Rocket, group: "secondary" },
];

/**
 * A preset's URL query as this table's filter values: the list filters split
 * on commas, the single-value ones as they are.
 */
export const questPresetValues = (query: QuestPresetQuery) => {
  const list = (value?: string) => (value ? value.split(",") : undefined);
  return {
    status: list(query.status) as QuestStatus[] | undefined,
    priority: list(query.priority) as
      | Array<"optional" | "low" | "medium" | "high">
      | undefined,
    tag: list(query.tag),
    release: list(query.release),
    assignee: query.assignee,
    stale: query.stale as "7" | "14" | "30" | undefined,
    completed: query.completed as "7" | "14" | "30" | undefined,
    epic: list(query.epic),
  };
};
