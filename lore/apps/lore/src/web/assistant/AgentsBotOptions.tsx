import { DropdownMenuRadioItem } from "@alepha/ui";
import { BotAvatar } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";

import type { AssistantAgent } from "./useAssistantAgents.ts";

export interface AgentsBotOptionsProps {
  /**
   * The project's own bots, last.
   */
  agents: AssistantAgent[];
  /**
   * The built-in job bots, after Lore.
   */
  jobAgents: AssistantAgent[];
  showLore: boolean;
  /**
   * Tells the two menus' options apart in a test.
   */
  testId: string;
}

/**
 * The bots of the Bots page's menus (#Q5958), as options of the radio group
 * they are drawn in: one list with no heading (#Q6607), Lore (`"lore"`)
 * first, then the built-in job bots, then the project's own.
 */
const AgentsBotOptions = (props: AgentsBotOptionsProps) => {
  const { tr } = useI18n();
  const bots: AssistantAgent[] = [
    ...(props.showLore
      ? [{ id: "lore", name: tr("assistant.title"), builtin: "lore" }]
      : []),
    ...props.jobAgents,
    ...props.agents,
  ];

  return (
    <>
      {bots.map((bot) => (
        <DropdownMenuRadioItem
          key={bot.id}
          value={bot.id}
          closeOnClick
          data-testid={props.testId}
          className="gap-2"
        >
          <BotAvatar
            name={bot.name}
            sprite={bot.sprite}
            builtin={bot.builtin}
            className="size-4 rounded-[4px]"
          />
          <span className="truncate">{bot.name}</span>
        </DropdownMenuRadioItem>
      ))}
    </>
  );
};

export default AgentsBotOptions;
