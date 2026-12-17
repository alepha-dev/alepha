import { jobRepositoryOf } from "@lore/core/schemas";
import { currentProjectAtom } from "@lore/core/web";
import { useClient, useStore } from "alepha/react";
import { useActionForm } from "alepha/react/form";

import type { ChatAgentController } from "../../../../api/controllers/ChatAgentController.ts";
import {
  type ChatAgentResource,
  chatAgentBodySchema,
} from "../../../../api/schemas/chatAgentResourceSchema.ts";
import type { BotDialogProps } from "./BotDialog.tsx";
import BotDialogAgentForm, {
  HOST_AGENT_PREFIX,
} from "./BotDialogAgentForm.tsx";

export interface BotDialogEditFormProps extends BotDialogProps {
  agent: ChatAgentResource;
}

const BotDialogEditForm = (props: BotDialogEditFormProps) => {
  const api = useClient<ChatAgentController>();
  const [project] = useStore(currentProjectAtom);
  const hasRepo =
    jobRepositoryOf(project?.repositoryUrl, {
      provider: project?.repositoryProvider,
    }) !== undefined;
  const initialAccountValue = props.agent.agent
    ? `${HOST_AGENT_PREFIX}${props.agent.agent}`
    : (props.agent.agentAccountName ?? props.agent.agentAccountId ?? null);
  const form = useActionForm(api.updateChatAgent, {
    id: "chat-agent-edit",
    schema: chatAgentBodySchema.partial(),
    params: { projectId: props.projectId, agentId: props.agent.id },
    initialValues: {
      handle: props.agent.handle,
      name: props.agent.name,
      prePrompt: props.agent.prePrompt ?? "",
      avatar: props.agent.avatarId ?? null,
      host: props.agent.hostSlug ?? props.agent.hostId ?? null,
      agentAccount: initialAccountValue,
      model: props.agent.model ?? null,
      source: props.agent.source ?? (hasRepo ? "read" : "none"),
      tools: props.agent.tools ?? [],
    },
    onSuccess: () => props.onSaved(),
  });
  return (
    <BotDialogAgentForm
      projectId={props.projectId}
      hasRepo={hasRepo}
      form={form}
      input={form.input}
      title={props.agent.handle}
      tools={props.tools}
      onClose={props.onClose}
    />
  );
};

export default BotDialogEditForm;
