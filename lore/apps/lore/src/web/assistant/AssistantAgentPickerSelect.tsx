import { Control } from "@alepha/ui/form";
import { ChatAgentAvatar } from "@lore/chat/web";
import { z } from "alepha";
import { useForm } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";

import { type AssistantAgent, JOB_AGENT_ID } from "./useAssistantAgents.ts";

export interface AssistantAgentPickerSelectProps {
  agents: AssistantAgent[];
  selected?: AssistantAgent;
  showLore?: boolean;
  showJob?: boolean;
  onSelect: (agentId: string | undefined) => void;
}

/**
 * Full-width minimal `<Control select>` used by `AgentsSidebar` (#Q5610) to
 * switch between Lore, Job (#E236), and the project's chat agents.
 */
const AssistantAgentPickerSelect = (props: AssistantAgentPickerSelectProps) => {
  const { tr } = useI18n();
  const label = tr("assistant.agent.pick");
  const showLore = props.showLore !== false;
  const showJob = Boolean(props.showJob);
  const loreTitle = tr("assistant.title");
  const jobTitle = tr("assistant.job.title");
  const selectedValue =
    props.selected?.id ?? (showLore ? LORE_AGENT_VALUE : JOB_AGENT_ID);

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
    ...(showLore
      ? [
          {
            value: LORE_AGENT_VALUE,
            label: loreTitle,
            icon: (
              <ChatAgentAvatar
                name={loreTitle}
                builtin="lore"
                className="size-5 shrink-0 rounded-[5px]"
              />
            ),
          },
        ]
      : []),
    ...(showJob
      ? [
          {
            value: JOB_AGENT_ID,
            label: jobTitle,
            icon: (
              <ChatAgentAvatar
                name={jobTitle}
                builtin="job"
                className="size-5 shrink-0 rounded-[5px]"
              />
            ),
          },
        ]
      : []),
    ...(showLore
      ? props.agents.map((agent) => ({
          value: agent.id,
          label: agent.name,
          icon: (
            <ChatAgentAvatar
              name={agent.name}
              avatarId={agent.avatarId}
              className="size-5 shrink-0 rounded-[5px]"
            />
          ),
        }))
      : []),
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
