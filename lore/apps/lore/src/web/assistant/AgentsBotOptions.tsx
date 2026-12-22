import {
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioItem,
} from "@alepha/ui";
import { BotAvatar } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";

import type { AssistantAgent } from "./useAssistantAgents.ts";

export interface AgentsBotOptionsProps {
  /**
   * The project's own bots, under its name.
   */
  agents: AssistantAgent[];
  /**
   * The built-in job bots, under "Built-in".
   */
  jobAgents: AssistantAgent[];
  showLore: boolean;
  projectTitle: string;
  /**
   * Tells the two menus' options apart in a test.
   */
  testId: string;
}

/**
 * The bots of the sidebar's two menus (#Q5958), as options of the radio
 * group they are drawn in: Lore (`"lore"`), the built-in job bots, then the
 * project's own. A group with no bot shows no heading.
 */
const AgentsBotOptions = (props: AgentsBotOptionsProps) => {
  const { tr } = useI18n();
  const groups = [
    {
      key: "builtin",
      label: tr("assistant.agent.builtinGroup"),
      bots: props.jobAgents,
    },
    { key: "project", label: props.projectTitle, bots: props.agents },
  ].filter((group) => group.bots.length > 0);

  return (
    <>
      {props.showLore && (
        <DropdownMenuRadioItem
          value="lore"
          closeOnClick
          data-testid={props.testId}
          className="gap-2"
        >
          <BotAvatar
            name={tr("assistant.title")}
            builtin="lore"
            className="size-4 rounded-[4px]"
          />
          {tr("assistant.title")}
        </DropdownMenuRadioItem>
      )}
      {groups.map((group) => (
        <DropdownMenuGroup key={group.key}>
          <DropdownMenuLabel data-testid={`${props.testId}-group`}>
            {group.label}
          </DropdownMenuLabel>
          {group.bots.map((bot) => (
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
        </DropdownMenuGroup>
      ))}
    </>
  );
};

export default AgentsBotOptions;
