import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import {
  AGENT_MODELS,
  agentSpecOf,
  agentSupportsChat,
  DEFAULT_AGENT,
  jobRepositoryOf,
} from "@lore/core/schemas";
import {
  currentProjectAtom,
  type I18n,
  MarkdownEditor,
  type MarkdownEditorMode,
  MarkdownModeToggle,
  useAgentRunDefaults,
} from "@lore/core/web";
import { useClient, useQuery, useStore } from "alepha/react";
import {
  type BaseInputField,
  useActionForm,
  useFormState,
  useFormValues,
} from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import {
  AtSign,
  Bot,
  Cpu,
  FolderGit2,
  KeyRound,
  Server,
  Wrench,
} from "lucide-react";
import { useState } from "react";

import type { ChatAgentController } from "../../../../api/controllers/ChatAgentController.ts";
import {
  type ChatAgentResource,
  chatAgentBodySchema,
} from "../../../../api/schemas/chatAgentResourceSchema.ts";

export interface BotDialogProps {
  projectId: number;
  /**
   * The agent to edit; absent creates one.
   */
  agentId?: string;
  /**
   * Every tool name an agent may declare, from the agent list.
   */
  tools: string[];
  onClose: () => void;
  onSaved: () => void;
}

/**
 * Create or edit a chat agent (#E170, #Q4199, #Q4891), in a dialog over the
 * settings list. The forms are built from the create and update actions,
 * so a handle or engine field the server refuses lands under its field.
 *
 * Editing reads the agent first: the list leaves the pre-prompt out.
 */
const BotDialog = (props: BotDialogProps) => {
  const api = useClient<ChatAgentController>();
  const { data: agent } = useQuery(
    {
      key: ["chat-agent", props.projectId, props.agentId],
      enabled: !!props.agentId,
      handler: () =>
        api.getChatAgent({
          params: { projectId: props.projectId, agentId: props.agentId! },
        }),
    },
    [api, props.projectId, props.agentId],
  );

  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      {/* A flex column whose body alone scrolls, so the title and the
          footer's Save stay in view however long the playbook (#Q4238). */}
      <DialogContent
        className="flex flex-col overflow-hidden sm:max-w-2xl"
        data-testid="chat-agent-dialog"
      >
        {!props.agentId ? (
          <CreateForm {...props} />
        ) : agent ? (
          <EditForm {...props} agent={agent} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
};

const HOST_AGENT_PREFIX = "host:";

const CreateForm = (props: BotDialogProps) => {
  const api = useClient<ChatAgentController>();
  const [project] = useStore(currentProjectAtom);
  const hasRepo = jobRepositoryOf(project?.repositoryUrl) !== undefined;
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
    <AgentForm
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

const EditForm = (props: BotDialogProps & { agent: ChatAgentResource }) => {
  const api = useClient<ChatAgentController>();
  const [project] = useStore(currentProjectAtom);
  const hasRepo = jobRepositoryOf(project?.repositoryUrl) !== undefined;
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
    <AgentForm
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

/**
 * The fields both forms share, bound to whichever form holds them.
 */
const AgentForm = (props: {
  projectId: number;
  hasRepo: boolean;
  form: { submit: () => Promise<unknown> } & Parameters<typeof useFormState>[0];
  input: Record<
    | "handle"
    | "name"
    | "avatar"
    | "host"
    | "agentAccount"
    | "model"
    | "source"
    | "tools"
    | "prePrompt",
    BaseInputField
  >;
  /**
   * Every tool name an agent may declare.
   */
  tools: string[];
  /**
   * The handle being edited, none when creating.
   */
  title: string | undefined;
  onClose: () => void;
}) => {
  const { tr } = useI18n<I18n, "en">();
  const { loading } = useFormState(props.form, ["loading"]);
  const values = useFormValues(props.form as never) as Record<string, unknown>;
  const defaults = useAgentRunDefaults(props.projectId, true);

  const selectedHost = typeof values.host === "string" ? values.host : "";
  const selectedAccount =
    typeof values.agentAccount === "string" ? values.agentAccount : "";
  const selectedModel = typeof values.model === "string" ? values.model : "";
  const selectedSource =
    typeof values.source === "string" ? values.source : undefined;

  const chatHosts = (defaults.hosts ?? []).filter(
    (host) => host.maxChatJobs != null,
  );
  const hostItems = [
    ...chatHosts.map((host) => ({ value: host.slug, label: host.slug })),
    ...(selectedHost && !chatHosts.some((host) => host.slug === selectedHost)
      ? [{ value: selectedHost, label: selectedHost }]
      : []),
  ];

  const effectiveHostSlug = selectedHost || defaults.defaultHost;
  const effectiveHostItem = defaults.hosts?.find(
    (host) => host.slug === effectiveHostSlug || host.id === effectiveHostSlug,
  );

  const hostRunnerItems = (effectiveHostItem?.tools ?? [])
    .filter(
      (tool) =>
        tool.kind === "agent" &&
        tool.found &&
        !tool.error &&
        tool.messages &&
        tool.signedIn !== false &&
        agentSupportsChat(tool.name),
    )
    .map((tool) => ({
      value: `${HOST_AGENT_PREFIX}${tool.name}`,
      label: `${agentSpecOf(tool.name)?.name ?? tool.name} (host)`,
    }));

  const chatAccounts = (defaults.accounts ?? []).filter((account) =>
    agentSupportsChat(account.agent),
  );
  const baseAccountItems = [
    ...chatAccounts.map((account) => ({
      value: account.name,
      label: account.name,
    })),
    ...hostRunnerItems,
  ];
  const accountItems = [
    ...baseAccountItems,
    ...(selectedAccount &&
    !baseAccountItems.some((item) => item.value === selectedAccount)
      ? [
          {
            value: selectedAccount,
            label: selectedAccount.startsWith(HOST_AGENT_PREFIX)
              ? `${agentSpecOf(selectedAccount.slice(HOST_AGENT_PREFIX.length))?.name ?? selectedAccount.slice(HOST_AGENT_PREFIX.length)} (host)`
              : selectedAccount,
          },
        ]
      : []),
  ];

  const effectiveAccountName = selectedAccount || defaults.defaultAccount;
  const effectiveAgent = selectedAccount.startsWith(HOST_AGENT_PREFIX)
    ? selectedAccount.slice(HOST_AGENT_PREFIX.length)
    : (defaults.accounts?.find((acc) => acc.name === effectiveAccountName)
        ?.agent ??
      defaults.defaultAgent ??
      DEFAULT_AGENT);

  const liveModels = effectiveHostItem?.tools?.find(
    (tool) =>
      tool.kind === "agent" &&
      tool.name === effectiveAgent &&
      tool.found &&
      !tool.error,
  )?.models;
  const baseModelItems = liveModels?.length
    ? liveModels.map((item) => ({
        value: item.id,
        label: item.label ?? item.id,
      }))
    : (AGENT_MODELS[effectiveAgent] ?? []).map((choice) => ({
        value: choice.model,
        label: choice.alias,
      }));
  const modelItems = [
    ...baseModelItems,
    ...(selectedModel &&
    !baseModelItems.some((item) => item.value === selectedModel)
      ? [{ value: selectedModel, label: selectedModel }]
      : []),
  ];

  const sourceItems = [
    ...(props.hasRepo || selectedSource === "read"
      ? [{ value: "read", label: tr("chat.bots.form.source.read") }]
      : []),
    { value: "none", label: tr("chat.bots.form.source.none") },
  ];

  return (
    <form
      className="flex min-h-0 flex-1 flex-col gap-4"
      data-testid="chat-agent-form"
      onSubmit={(event) => {
        event.preventDefault();
        void props.form.submit();
      }}
    >
      <DialogHeader>
        <DialogTitle>
          {props.title
            ? tr("chat.bots.form.editTitle", { args: [props.title] })
            : tr("chat.bots.form.createTitle")}
        </DialogTitle>
      </DialogHeader>
      <div
        className="-mx-4 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4"
        data-testid="chat-agent-form-body"
      >
        <div className="grid gap-4 sm:grid-cols-[96px_1fr]">
          <div data-testid="chat-agent-avatar-field">
            <Control
              input={props.input.avatar}
              label={tr("chat.bots.form.avatar")}
              upload={{
                accept: "image/*",
                maxSize: 2 * 1024 * 1024,
                // `ChatBuckets.AGENT_AVATAR_BUCKET`, a server class the page
                // does not import.
                bucket: "chat-agent-avatars",
                image: { maxWidth: 256 },
              }}
            />
          </div>
          <div className="flex flex-col gap-4">
            <div data-testid="chat-agent-handle">
              <Control
                input={props.input.handle}
                label={tr("chat.bots.form.handle")}
                description={tr("chat.bots.form.handleHint")}
                icon={AtSign}
              />
            </div>
            <div data-testid="chat-agent-name">
              <Control
                input={props.input.name}
                label={tr("chat.bots.form.name")}
                icon={Bot}
              />
            </div>
          </div>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div data-testid="chat-agent-host">
            <Control
              input={props.input.host}
              label={tr("chat.bots.form.host")}
              description={tr("chat.bots.form.hostHint")}
              select
              clearable
              clearLabel={
                defaults.defaultHost
                  ? tr("chat.bots.form.projectDefault", {
                      args: [defaults.defaultHost],
                    })
                  : tr("chat.bots.form.projectDefaultNone")
              }
              items={hostItems}
              icon={Server}
            />
          </div>
          <div data-testid="chat-agent-account">
            <Control
              input={props.input.agentAccount}
              label={tr("chat.bots.form.account")}
              description={tr("chat.bots.form.accountHint")}
              select
              clearable
              clearLabel={
                defaults.defaultAccount
                  ? tr("chat.bots.form.projectDefault", {
                      args: [defaults.defaultAccount],
                    })
                  : tr("chat.bots.form.projectDefaultNone")
              }
              items={accountItems}
              icon={KeyRound}
            />
          </div>
          <div data-testid="chat-agent-model">
            <Control
              input={props.input.model}
              label={tr("chat.bots.form.model")}
              description={tr("chat.bots.form.modelHint")}
              select
              clearable
              clearLabel={tr("chat.bots.form.modelPlaceholder")}
              items={modelItems}
              icon={Cpu}
            />
          </div>
          <div className="flex flex-col gap-1" data-testid="chat-agent-source">
            <Control
              input={props.input.source}
              label={tr("chat.bots.form.source")}
              select
              items={sourceItems}
              icon={FolderGit2}
            />
            <p
              className="text-muted-foreground text-xs"
              data-testid="chat-agent-source-notice"
            >
              {props.hasRepo
                ? tr("chat.bots.form.sourceHint")
                : tr("chat.bots.form.sourceNoRepo")}
            </p>
          </div>
        </div>
        {/* The tools it uses (#Q4430): a multi-select over the assistant's
            own names, empty meaning all of them. */}
        <div data-testid="chat-agent-tools">
          <Control
            input={props.input.tools}
            label={tr("chat.bots.form.tools")}
            description={tr("chat.bots.form.toolsHint")}
            placeholder={tr("chat.bots.form.toolsPlaceholder")}
            countLabel={(count) =>
              tr("chat.bots.toolCount.other", { args: [String(count)] })
            }
            items={props.tools}
            icon={Wrench}
          />
        </div>
        <Control
          input={props.input.prePrompt}
          label={tr("chat.bots.form.prePrompt")}
          description={tr("chat.bots.form.prePromptHint")}
          custom={PrePromptEditor}
        />
      </div>
      <DialogFooter className="mt-0">
        <Button type="button" variant="outlined" onClick={props.onClose}>
          {tr("chat.bots.form.cancel")}
        </Button>
        <Button type="submit" loading={loading} data-testid="chat-agent-save">
          {tr("chat.bots.form.save")}
        </Button>
      </DialogFooter>
    </form>
  );
};

/**
 * The pre-prompt's Markdown editor, tall enough for a playbook and bounded
 * to half the viewport, with the edit and view toggle in its corner as the
 * release description has it.
 */
const PrePromptEditor = (props: {
  value?: unknown;
  onChange?: (value: unknown) => void;
}) => {
  const [mode, setMode] = useState<MarkdownEditorMode>("edit");
  return (
    <div className="relative" data-testid="chat-agent-preprompt">
      <MarkdownModeToggle
        mode={mode}
        onChange={setMode}
        iconOnly
        className="absolute top-1.5 right-1.5 z-10 border bg-transparent"
      />
      {/* Bounded: a long playbook scrolls here, not the whole dialog. */}
      <div className="max-h-[50dvh] overflow-y-auto rounded-lg">
        <MarkdownEditor
          value={typeof props.value === "string" ? props.value : ""}
          onChange={(next) => props.onChange?.(next)}
          mode={mode}
          lineNumbers={false}
          minHeight={320}
        />
      </div>
    </div>
  );
};

export default BotDialog;
