import {
  Button,
  ButtonGroup,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@alepha/ui";
import { BotAvatar } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { ChevronDown, Plus } from "lucide-react";

import AgentsBotOptions from "./AgentsBotOptions.tsx";
import { type AssistantAgent, isJobAgentId } from "./useAssistantAgents.ts";

export interface AgentsNewButtonProps {
  agents: AssistantAgent[];
  jobAgents: AssistantAgent[];
  showLore: boolean;
  projectTitle: string;
  /**
   * The bot a new session is with, `undefined` for Lore.
   */
  selected?: AssistantAgent;
  /**
   * New is the page the member is on.
   */
  active: boolean;
  /**
   * With one bot and nothing to create, New is a plain button.
   */
  hasMenu: boolean;
  canCreateBot: boolean;
  onNew: () => void;
  onSelect: (agentId: string | undefined) => void;
  onNewBot: () => void;
}

/**
 * The Bots sidebar's New, a split button (#Q5958): the left part opens the
 * New page of the bot shown on the right, whose menu picks another, or makes
 * one ("New bot" is an action: it leaves the bot picked).
 */
const AgentsNewButton = (props: AgentsNewButtonProps) => {
  const { tr } = useI18n();
  const name = props.selected?.name ?? tr("assistant.title");
  const newButton = (
    <Button
      type="button"
      variant="outlined"
      data-testid="assistant-harness-new-session"
      aria-current={props.active ? "page" : undefined}
      onClick={props.onNew}
      className={cn(
        "min-w-0 flex-1 justify-start gap-2 px-2",
        !props.hasMenu && "w-full",
        props.active && "bg-hover",
      )}
    >
      <Plus className="size-3.5" aria-hidden="true" />
      <span className="truncate">
        {isJobAgentId(props.jobAgents, props.selected?.id)
          ? tr("assistant.job.newSession")
          : tr("assistant.newSession")}
      </span>
    </Button>
  );
  if (!props.hasMenu) return newButton;

  return (
    <ButtonGroup className="w-full" data-testid="agents-new">
      {newButton}
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              type="button"
              variant="outlined"
              aria-label={`${tr("assistant.agent.pick")}: ${name}`}
              data-testid="agents-bot-menu"
              className="gap-1 px-2"
            />
          }
        >
          <BotAvatar
            name={name}
            sprite={props.selected?.sprite}
            builtin={props.selected ? props.selected.builtin : "lore"}
            className="size-4 rounded-[4px]"
          />
          <ChevronDown className="size-3.5" aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-48">
          <DropdownMenuRadioGroup
            value={props.selected?.id ?? "lore"}
            onValueChange={(value) =>
              props.onSelect(value === "lore" ? undefined : String(value))
            }
          >
            <AgentsBotOptions
              agents={props.agents}
              jobAgents={props.jobAgents}
              showLore={props.showLore}
              projectTitle={props.projectTitle}
              testId="agents-bot-option"
            />
          </DropdownMenuRadioGroup>
          {props.canCreateBot && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                data-testid="agents-new-bot"
                onClick={props.onNewBot}
                className="text-primary gap-2"
              >
                <Plus className="size-4" aria-hidden="true" />
                {tr("assistant.agent.newBot")}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </ButtonGroup>
  );
};

export default AgentsNewButton;
