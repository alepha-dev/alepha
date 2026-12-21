import { jobRepositoryOf } from "@lore/core/schemas";
import { currentProjectAtom } from "@lore/core/web";
import { useClient, useStore } from "alepha/react";
import { useActionForm } from "alepha/react/form";

import type { BotController } from "../../../../api/controllers/BotController.ts";
import {
  type BotResource,
  botBodySchema,
} from "../../../../api/schemas/botResourceSchema.ts";
import type { BotDialogProps } from "./BotDialog.tsx";
import BotDialogAgentForm, {
  HOST_AGENT_PREFIX,
} from "./BotDialogAgentForm.tsx";

export interface BotDialogEditFormProps extends BotDialogProps {
  agent: BotResource;
}

const BotDialogEditForm = (props: BotDialogEditFormProps) => {
  const api = useClient<BotController>();
  const [project] = useStore(currentProjectAtom);
  const hasRepo =
    jobRepositoryOf(project?.repositoryUrl, {
      provider: project?.repositoryProvider,
    }) !== undefined;
  const initialAccountValue = props.agent.agent
    ? `${HOST_AGENT_PREFIX}${props.agent.agent}`
    : (props.agent.agentAccountName ?? props.agent.agentAccountId ?? null);
  // A built-in is saved by its handle (#E240): its first edit stores the
  // project's override.
  const builtin = props.agent.builtin ? props.agent : undefined;
  const form = useActionForm(api.updateBot, {
    id: "bot-edit",
    schema: botBodySchema.partial(),
    params: { projectId: props.projectId, botId: props.agent.id },
    initialValues: {
      handle: props.agent.handle,
      name: props.agent.name,
      prePrompt: props.agent.prePrompt ?? "",
      ...(builtin ? {} : { sprite: props.agent.sprite }),
      host: props.agent.hostSlug ?? props.agent.hostId ?? null,
      agentAccount: initialAccountValue,
      model: props.agent.model ?? null,
      ...(builtin?.mode === "job"
        ? {}
        : { source: props.agent.source ?? (hasRepo ? "read" : "none") }),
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
      {...(builtin ? { builtin } : {})}
      tools={props.tools}
      onClose={props.onClose}
    />
  );
};

export default BotDialogEditForm;
