import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuTrigger,
} from "@alepha/ui";
import { BotAvatar } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { ChevronsUpDown } from "lucide-react";

import AgentsBotOptions from "./AgentsBotOptions.tsx";
import type { AssistantAgent } from "./useAssistantAgents.ts";

export interface AgentsBotSwitchProps {
  /**
   * The bot of the page, `"lore"` for Lore.
   */
  bot: AssistantAgent;
  agents: AssistantAgent[];
  jobAgents: AssistantAgent[];
  showLore: boolean;
  /**
   * Another bot was picked, `undefined` for Lore.
   */
  onSelect: (agentId: string | undefined) => void;
  /**
   * Its width, and the size of the name: the phone bar's by default.
   */
  className?: string;
  nameClassName?: string;
}

/**
 * Who answers, in the Bots page's bar on a phone (#Q6112) and in the header
 * of the assistant's panel (#Q6845): the bot's picture and name, whose menu
 * opens a new session with another. With one bot there is nothing to switch,
 * and it is not a button.
 */
const AgentsBotSwitch = (props: AgentsBotSwitchProps) => {
  const { tr } = useI18n();
  const { bot } = props;
  const count =
    (props.showLore ? 1 + props.agents.length : 0) + props.jobAgents.length;
  const face = (
    <>
      <BotAvatar
        name={bot.name}
        sprite={bot.sprite}
        builtin={bot.builtin}
        className="size-6 rounded-[6px]"
      />
      <span
        className={cn("truncate text-sm font-semibold", props.nameClassName)}
      >
        {bot.name}
      </span>
    </>
  );
  if (count < 2) {
    return (
      <span
        data-testid="agents-bot"
        className={cn(
          "flex max-w-[60%] shrink-0 items-center gap-2",
          props.className,
        )}
      >
        {face}
      </span>
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="minimal"
            aria-label={`${tr("assistant.agent.pick")}: ${bot.name}`}
            data-testid="agents-bot-switch"
            className={cn(
              "-ms-2 max-w-[60%] shrink-0 gap-2 px-2",
              props.className,
            )}
          />
        }
      >
        {face}
        <ChevronsUpDown
          className="text-muted-foreground size-3.5"
          aria-hidden="true"
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-52">
        <DropdownMenuRadioGroup
          value={bot.id}
          onValueChange={(value) =>
            props.onSelect(value === "lore" ? undefined : String(value))
          }
        >
          <AgentsBotOptions
            agents={props.showLore ? props.agents : []}
            jobAgents={props.jobAgents}
            showLore={props.showLore}
            testId="agents-bot-switch-option"
          />
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

export default AgentsBotSwitch;
