import { jobRepositoryOf } from "@lore/core/schemas";
import { currentProjectAtom } from "@lore/core/web";
import { useClient, useStore } from "alepha/react";
import { useActionForm } from "alepha/react/form";

import type { ChatAgentController } from "../../../../api/controllers/ChatAgentController.ts";
import { chatAgentBodySchema } from "../../../../api/schemas/chatAgentResourceSchema.ts";
import type { BotDialogProps } from "./BotDialog.tsx";
import BotDialogAgentForm from "./BotDialogAgentForm.tsx";

export type BotDialogCreateFormProps = BotDialogProps;

const BotDialogCreateForm = (props: BotDialogCreateFormProps) => {
  const api = useClient<ChatAgentController>();
  const [project] = useStore(currentProjectAtom);
  const hasRepo =
    jobRepositoryOf(project?.repositoryUrl, {
      provider: project?.repositoryProvider,
    }) !== undefined;
  const form = useActionForm(api.createChatAgent, {
    id: "chat-agent-create",
    schema: chatAgentBodySchema,
    params: { projectId: props.projectId },
    initialValues: {
      handle: "",
      name: "",
      prePrompt: "",
      host: null,
      agentAccount: null,
      model: null,
      source: hasRepo ? "read" : "none",
      tools: [],
    },
    onSuccess: () => props.onSaved(),
  });
  return (
    <BotDialogAgentForm
      projectId={props.projectId}
      hasRepo={hasRepo}
      form={form}
      input={form.input}
      title={undefined}
      tools={props.tools}
      onClose={props.onClose}
    />
  );
};

export default BotDialogCreateForm;
