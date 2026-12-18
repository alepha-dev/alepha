import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@alepha/ui";
import { ChatAgentAvatar } from "@lore/chat/web";
import { useI18n } from "alepha/react/i18n";
import { ChevronsUpDown } from "lucide-react";

import { type AssistantAgent, JOB_AGENT_ID } from "./useAssistantAgents.ts";

export interface AssistantAgentPickerProps {
  agents: AssistantAgent[];
  /**
   * The agent picked, `undefined` for Lore.
   */
  selected?: AssistantAgent;
  onSelect: (agentId: string | undefined) => void;
  /**
   * `"icon"` (default) renders the compact header button used by the floating
   * panel; `"button"` renders a full-width outlined selector with avatar, name
   * and chevron for `AgentsSidebar` (#Q5610).
   */
  variant?: "icon" | "button";
  /**
   * Show the built-in `Lore` bot and custom chat agents (default `true`).
   * Set `false` in `prompts`-only projects where `chat` is off (#E236).
   */
  showLore?: boolean;
  /**
   * Show the built-in `Job` bot (Agents mode when `prompts` + `machine:read`;
   * excluded from the floating `AiChatFloat` card per #E236 Review Decision 5).
   */
  showJob?: boolean;
}

/**
 * Who the assistant's panel talks to (#Q4827, #Q5610), in its header: Lore,
 * then the project's chat agents, each with its picture. Picking one starts a
 * new conversation with it.
 */
const AssistantAgentPicker = (props: AssistantAgentPickerProps) => {
  const { tr } = useI18n();
  const label = tr("assistant.agent.pick");
  const isButton = props.variant === "button";
  const showLore = props.showLore !== false;
  const showJob = Boolean(props.showJob);
  const selectedName =
    props.selected?.id === JOB_AGENT_ID
      ? tr("assistant.job.title")
      : (props.selected?.name ?? tr("assistant.title"));
  const selectedBuiltin =
    props.selected?.builtin ?? (!props.selected ? "lore" : undefined);
  return (
    <DropdownMenu>
      {isButton ? (
        <DropdownMenuTrigger
          render={
            <Button
              type="button"
              size="sm"
              variant="outlined"
              aria-label={label}
              data-testid="assistant-agent-picker"
              className="w-full justify-between gap-2 px-2"
            />
          }
        >
          <span className="flex min-w-0 items-center gap-2">
            <ChatAgentAvatar
              name={selectedName}
              avatarId={props.selected?.avatarId}
              builtin={selectedBuiltin}
              className="size-5 shrink-0 rounded-[5px]"
            />
            <span className="truncate text-sm font-medium">{selectedName}</span>
          </span>
          <ChevronsUpDown
            className="text-muted-foreground size-3.5 shrink-0"
            aria-hidden="true"
          />
        </DropdownMenuTrigger>
      ) : (
        <Tooltip>
          <TooltipTrigger
            render={
              <DropdownMenuTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="minimal"
                    aria-label={label}
                    data-testid="assistant-agent-picker"
                  />
                }
              />
            }
          >
            <ChevronsUpDown className="size-4" />
          </TooltipTrigger>
          <TooltipContent>{label}</TooltipContent>
        </Tooltip>
      )}
      <DropdownMenuContent
        align={isButton ? "start" : "end"}
        className={isButton ? "min-w-(--anchor-width)" : undefined}
      >
        <DropdownMenuRadioGroup
          value={props.selected?.id ?? ""}
          onValueChange={(value) =>
            props.onSelect(value ? String(value) : undefined)
          }
        >
          {showLore && (
            <DropdownMenuRadioItem
              value=""
              data-testid="assistant-agent-lore"
              className="gap-2"
            >
              <ChatAgentAvatar
                name={tr("assistant.title")}
                builtin="lore"
                className="size-4"
              />
              {tr("assistant.title")}
            </DropdownMenuRadioItem>
          )}
          {showJob && (
            <DropdownMenuRadioItem
              value={JOB_AGENT_ID}
              data-testid="assistant-agent-job"
              className="gap-2"
            >
              <ChatAgentAvatar
                name={tr("assistant.job.title")}
                builtin="job"
                className="size-4 rounded-[4px]"
              />
              {tr("assistant.job.title")}
            </DropdownMenuRadioItem>
          )}
          {showLore &&
            props.agents.map((agent) => (
              <DropdownMenuRadioItem
                key={agent.id}
                value={agent.id}
                data-testid="assistant-agent-option"
                className="gap-2"
              >
                <ChatAgentAvatar
                  name={agent.name}
                  avatarId={agent.avatarId}
                  className="size-4 rounded-[4px]"
                />
                {agent.name}
              </DropdownMenuRadioItem>
            ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

export default AssistantAgentPicker;
