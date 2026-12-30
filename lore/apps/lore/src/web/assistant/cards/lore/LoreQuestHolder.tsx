import { UserAvatar } from "@alepha/ui";
import { displayName, useProjectUsers, ProjectUserChip } from "@lore/core/web";
import { type LiveQuest, QuestAssignee } from "@lore/plan/web";

export interface LoreQuestHolderProps {
  quest: LiveQuest;
}

/**
 * Who holds the quest of a card: the member, and the bot that works it.
 */
const LoreQuestHolder = (props: LoreQuestHolderProps) => {
  const { quest } = props;
  const users = useProjectUsers();
  if (!quest.acceptedBy && !quest.agentBot?.jobId) return null;
  const user = users.find((it) => it.id === quest.acceptedBy);
  return (
    <span data-testid="lore-quest-holder" className="flex shrink-0">
      <QuestAssignee
        quest={{
          shortId: quest.number,
          acceptedBy: quest.acceptedBy,
          agentBot: quest.agentBot,
          agentJobId: quest.agentBot?.jobId,
        }}
        size="size-5"
        memberName={String(displayName(user, quest.acceptedBy))}
        member={
          quest.acceptedBy ? (
            <ProjectUserChip
              user={user}
              fallback={<UserAvatar public user={user} className="size-5" />}
            />
          ) : undefined
        }
      />
    </span>
  );
};

export default LoreQuestHolder;
