import { useI18n } from "alepha/react/i18n";

import type { LoreCardContext } from "./LoreCardContext.ts";
import LoreCardFrame from "./LoreCardFrame.tsx";
import LoreQuestsRow, { type LoreQuestsRowQuest } from "./LoreQuestsRow.tsx";

export interface LoreQuestsCardProps {
  quests: LoreQuestsRowQuest[];
  context: LoreCardContext;
}

/**
 * Several quests filed one after the other (#Q6591): one card, a line each,
 * the last one written as the agent writes it.
 */
const LoreQuestsCard = (props: LoreQuestsCardProps) => {
  const { tr } = useI18n();
  const { quests } = props;
  const pending = quests.some((it) => it.state === "running");
  const filed = quests.filter((it) => it.state === "done").length;
  const at = quests.findLastIndex(
    (it) => it.state === "running" && it.card.writing !== undefined,
  );
  return (
    <LoreCardFrame
      testId="lore-quests-card"
      writing={at >= 0}
      pending={pending}
    >
      <div className="border-border flex h-8 items-center border-b px-3.5 text-xs font-medium">
        {filed === 0
          ? tr("assistant.card.lore.newQuests")
          : filed === 1
            ? tr("assistant.card.lore.filed.one")
            : tr("assistant.card.lore.filed.many", { args: [String(filed)] })}
      </div>
      <ul className="py-1">
        {quests.map((quest, index) => (
          <LoreQuestsRow
            key={quest.id}
            quest={quest}
            writing={index === at}
            context={props.context}
          />
        ))}
      </ul>
    </LoreCardFrame>
  );
};

export default LoreQuestsCard;
