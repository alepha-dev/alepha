import { Control } from "@alepha/ui/form";
import { ChatAgentAvatar } from "@lore/chat/web";
import { z } from "alepha";
import { useForm } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";

import type { AssistantAgent } from "./useAssistantAgents.ts";

export interface AssistantAgentPickerSelectProps {
  agents: AssistantAgent[];
  selected?: AssistantAgent;
  onSelect: (agentId: string | undefined) => void;
}

/**
 * Full-width minimal `<Control select>` used by `AgentsSidebar` (#Q5610) to
 * switch between Lore and the project's chat agents.
 */
const AssistantAgentPickerSelect = (props: AssistantAgentPickerSelectProps) => {
  const { tr } = useI18n();
  const label = tr("assistant.agent.pick");
  const loreTitle = tr("assistant.title");
  const selectedValue = props.selected?.id ?? LORE_AGENT_VALUE;

  const form = useForm(
    {
      schema: z.object({ agent: z.string() }),
      initialValues: { agent: selectedValue },
      keepDirty: false,
      handler: async () => {},
      onChange: (key, value) => {
        if (key !== "agent" || typeof value !== "string") return;
        const nextId = value === LORE_AGENT_VALUE ? undefined : value;
        if (nextId !== props.selected?.id) {
          props.onSelect(nextId);
        }
      },
    },
    [],
  );

  const items = [
    {
      value: LORE_AGENT_VALUE,
      label: loreTitle,
      icon: (
        <ChatAgentAvatar
          name={loreTitle}
          builtin
          className="size-5 shrink-0 rounded-[5px]"
        />
      ),
    },
    ...props.agents.map((agent) => ({
      value: agent.id,
      label: agent.name,
      icon: (
        <ChatAgentAvatar
          name={agent.name}
          avatarId={agent.avatarId}
          className="size-5 shrink-0 rounded-[5px]"
        />
      ),
    })),
  ];

  return (
    <Control
      input={form.input.agent}
      select
      label=""
      icon={null}
      minimal
      inputProps={{
        "aria-label": label,
        "data-testid": "assistant-agent-picker",
      }}
      triggerClassName="mx-0 h-8 px-2 font-medium"
      items={items}
    />
  );
};

const LORE_AGENT_VALUE = "__lore__";

export default AssistantAgentPickerSelect;
