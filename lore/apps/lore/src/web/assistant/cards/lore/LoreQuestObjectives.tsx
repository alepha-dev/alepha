import { cn } from "@alepha/ui";
import type { TraceLoreCard } from "@lore/core/schemas";
import type { QuestController } from "@lore/plan/api";
import type { LiveQuest } from "@lore/plan/web";
import { useClient, useQuery } from "alepha/react";
import { Circle, CircleCheck } from "lucide-react";

export interface LoreQuestObjectivesProps {
  card: TraceLoreCard;
  quest: LiveQuest | undefined;
  projectId: number;
}

/**
 * The objectives of a card's quest, opened: which are done is read then,
 * since the card only follows how many. Until it is known, and for a quest
 * the reader cannot read, what the call wrote.
 */
const LoreQuestObjectives = (props: LoreQuestObjectivesProps) => {
  const { card, quest, projectId } = props;
  const questApi = useClient<QuestController>();
  const progress = `${quest?.objectives?.completed}/${quest?.objectives?.total}`;
  const number = quest?.number;
  const read = useQuery(
    {
      key: ["quest-objectives", projectId, number, progress],
      enabled: number !== undefined,
      keepPreviousData: true,
      handler: async () =>
        (
          await questApi.getQuestByShortId({
            params: { projectId, shortId: number as number },
          })
        ).objectives,
      onError: () => {},
    },
    [questApi, projectId, number, progress],
  );
  const objectives =
    read.data ??
    (card.objectives ?? []).map((title, id) => ({
      id,
      title,
      completed: false,
    }));
  return (
    <ul
      data-testid="lore-objectives"
      className="border-border mt-1.5 flex flex-col gap-1 border-t pt-2 text-[13px]"
    >
      {objectives.map((objective) => (
        <li key={objective.id} className="flex gap-2">
          {objective.completed ? (
            <CircleCheck
              aria-hidden="true"
              className="text-success-text mt-0.5 size-3.5 shrink-0"
            />
          ) : (
            <Circle
              aria-hidden="true"
              className="text-muted-foreground mt-0.5 size-3.5 shrink-0"
            />
          )}
          <span
            className={cn(
              "min-w-0 break-words",
              objective.completed && "text-muted-foreground line-through",
            )}
          >
            {objective.title}
          </span>
        </li>
      ))}
    </ul>
  );
};

export default LoreQuestObjectives;
