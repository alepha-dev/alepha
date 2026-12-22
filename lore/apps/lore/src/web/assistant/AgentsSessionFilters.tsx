import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@alepha/ui";
import { BotAvatar } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { ChevronDown, Zap } from "lucide-react";

import AgentsBotOptions from "./AgentsBotOptions.tsx";
import type { AssistantAgent } from "./useAssistantAgents.ts";

export interface AgentsSessionFiltersProps {
  agents: AssistantAgent[];
  jobAgents: AssistantAgent[];
  showLore: boolean;
  projectTitle: string;
  /**
   * The one bot listed (`"lore"`, or a bot's id), every bot when absent.
   */
  bot?: string;
  onBot: (bot: string | undefined) => void;
  automated: boolean;
  onAutomated: (automated: boolean) => void;
}

/**
 * What the sidebar's list shows (#Q5958): one bot's sessions or every bot's,
 * and whether the automated runs that ended well are among them.
 */
const AgentsSessionFilters = (props: AgentsSessionFiltersProps) => {
  const { tr } = useI18n();
  const bot = [...props.jobAgents, ...props.agents].find(
    (it) => it.id === props.bot,
  );
  const label = !props.bot
    ? tr("assistant.filter.allBots")
    : (bot?.name ?? tr("assistant.title"));

  return (
    <div
      data-testid="agents-filters"
      className="flex h-7 items-center justify-between gap-1"
    >
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              type="button"
              variant="minimal"
              size="sm"
              aria-label={`${tr("assistant.filter.bot")}: ${label}`}
              data-testid="agents-filter-bot"
              className={cn(
                "min-w-0 shrink gap-1.5 px-2",
                !props.bot && "text-muted-foreground",
              )}
            />
          }
        >
          {props.bot && (
            <BotAvatar
              name={label}
              sprite={bot?.sprite}
              builtin={bot ? bot.builtin : "lore"}
              className="size-4 rounded-[4px]"
            />
          )}
          <span className="truncate">{label}</span>
          <ChevronDown className="size-3.5" aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-48">
          <DropdownMenuRadioGroup
            value={props.bot ?? ""}
            onValueChange={(value) =>
              props.onBot(value ? String(value) : undefined)
            }
          >
            <DropdownMenuRadioItem
              value=""
              closeOnClick
              data-testid="agents-filter-all"
            >
              {tr("assistant.filter.allBots")}
            </DropdownMenuRadioItem>
            <AgentsBotOptions
              agents={props.agents}
              jobAgents={props.jobAgents}
              showLore={props.showLore}
              projectTitle={props.projectTitle}
              testId="agents-filter-option"
            />
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <Button
        type="button"
        variant="minimal"
        size="sm"
        aria-pressed={props.automated}
        title={tr("assistant.filter.automatedHint")}
        data-testid="agents-filter-automated"
        onClick={() => props.onAutomated(!props.automated)}
        className={cn(
          "shrink-0 gap-1.5 px-2",
          props.automated ? "bg-hover" : "text-muted-foreground",
        )}
      >
        <Zap className="size-3.5" aria-hidden="true" />
        {tr("assistant.filter.automated")}
      </Button>
    </div>
  );
};

export default AgentsSessionFilters;
