import { Control } from "@alepha/ui/form";
import { BotAvatar } from "@lore/chat/web";
import { z } from "alepha";
import { useForm } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";

import { type AssistantAgent, JOB_AGENT_ID } from "./useAssistantAgents.ts";

export interface AssistantAgentPickerSelectProps {
  agents: AssistantAgent[];
  /**
   * The job-mode built-ins (#E240), listed after the interactive bots.
   */
  jobAgents?: AssistantAgent[];
  selected?: AssistantAgent;
  showLore?: boolean;
  showJob?: boolean;
  onSelect: (agentId: string | undefined) => void;
}

/**
 * Full-width minimal `<Control select>` used by `AgentsSidebar` (#Q5610) to
 * switch between the interactive bots (Lore, then the project's) and the
 * job-backed ones (`Job` and the other job-mode built-ins, #E236, #E240), in
 * that order.
 */
const AssistantAgentPickerSelect = (props: AssistantAgentPickerSelectProps) => {
  const { tr } = useI18n();
  const label = tr("assistant.agent.pick");
  const showLore = props.showLore !== false;
  const showJob = Boolean(props.showJob);
  const loreTitle = tr("assistant.title");
  const jobAgents = showJob ? (props.jobAgents ?? []) : [];
  const selectedValue =
    props.selected?.id ??
    (showLore ? LORE_AGENT_VALUE : (jobAgents[0]?.id ?? JOB_AGENT_ID));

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
              <BotAvatar
                name={loreTitle}
                builtin="lore"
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
            <BotAvatar
              name={agent.name}
              avatarId={agent.avatarId}
              className="size-5 shrink-0 rounded-[5px]"
            />
          ),
        }))
      : []),
    ...jobAgents.map((agent) => ({
      value: agent.id,
      label: agent.name,
      icon: (
        <BotAvatar
          name={agent.name}
          builtin={agent.builtin ?? agent.id}
          icon={agent.icon}
          tone={agent.tone}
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
