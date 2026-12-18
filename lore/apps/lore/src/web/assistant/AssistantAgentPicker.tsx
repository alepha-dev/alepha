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

import type { AssistantAgent } from "./useAssistantAgents.ts";

export interface AssistantAgentPickerProps {
  agents: AssistantAgent[];
  /**
   * The agent picked, `undefined` for Lore.
   */
  selected?: AssistantAgent;
  onSelect: (agentId: string | undefined) => void;
}

/**
 * Who the assistant's panel talks to (#Q4827), in its header: Lore, then
 * the project's chat agents, each with its picture. Picking one starts a
 * new conversation with it.
 */
const AssistantAgentPicker = (props: AssistantAgentPickerProps) => {
  const { tr } = useI18n();
  const label = tr("assistant.agent.pick");
  return (
    <DropdownMenu>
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
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup
          value={props.selected?.id ?? ""}
          onValueChange={(value) =>
            props.onSelect(value ? String(value) : undefined)
          }
        >
          <DropdownMenuRadioItem
            value=""
            data-testid="assistant-agent-lore"
            className="gap-2"
          >
            <ChatAgentAvatar
              name={tr("assistant.title")}
              builtin
              className="size-4"
            />
            {tr("assistant.title")}
          </DropdownMenuRadioItem>
          {props.agents.map((agent) => (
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
