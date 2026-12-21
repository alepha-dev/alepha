import { Button, DialogFooter, DialogHeader, DialogTitle } from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import {
  AGENT_MODELS,
  agentSpecOf,
  agentSupportsChat,
  DEFAULT_AGENT,
} from "@lore/core/schemas";
import { useAgentRunDefaults } from "@lore/core/web";
import {
  type BaseInputField,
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

import type { BotResource } from "../../../../api/schemas/botResourceSchema.ts";
import { BotSprites } from "../../../../schemas/BotSprites.ts";
import BotAvatar from "../BotAvatar.tsx";
import BotDialogPrePromptEditor from "./BotDialogPrePromptEditor.tsx";
import BotSpritePicker from "./BotSpritePicker.tsx";

export interface BotDialogAgentFormProps {
  projectId: number;
  hasRepo: boolean;
  form: { submit: () => Promise<unknown> } & Parameters<typeof useFormState>[0];
  input: Record<
    | "handle"
    | "name"
    | "sprite"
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
  /**
   * The built-in being edited (#E240): its handle and name are read-only,
   * it shows its own sprite instead of the sprite picker, and a job-mode one
   * offers every agent (not only chat-capable ones) and no source, which
   * its prompts choose.
   */
  builtin?: Pick<BotResource, "handle" | "name" | "mode" | "sprite">;
  onClose: () => void;
}

/**
 * The fields both forms share, bound to whichever form holds them.
 */
const BotDialogAgentForm = (props: BotDialogAgentFormProps) => {
  const { tr } = useI18n();
  const { loading } = useFormState(props.form, ["loading"]);
  const values = useFormValues(props.form as never) as Record<string, unknown>;
  const defaults = useAgentRunDefaults(props.projectId, true);
  // A job-mode built-in runs agent jobs, not chat sessions (#E240).
  const jobMode = props.builtin?.mode === "job";
  const runsHere = (agent: string) => jobMode || agentSupportsChat(agent);

  const selectedHost = typeof values.host === "string" ? values.host : "";
  const selectedAccount =
    typeof values.agentAccount === "string" ? values.agentAccount : "";
  const selectedModel = typeof values.model === "string" ? values.model : "";
  const selectedSource =
    typeof values.source === "string" ? values.source : undefined;

  const chatHosts = (defaults.hosts ?? []).filter(
    (host) => jobMode || host.maxChatJobs != null,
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
        (jobMode || tool.messages) &&
        tool.signedIn !== false &&
        runsHere(tool.name),
    )
    .map((tool) => ({
      value: `${HOST_AGENT_PREFIX}${tool.name}`,
      label: `${agentSpecOf(tool.name)?.name ?? tool.name} (host)`,
    }));

  const chatAccounts = (defaults.accounts ?? []).filter((account) =>
    runsHere(account.agent),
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
      data-testid="bot-form"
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
        data-testid="bot-form-body"
      >
        <div className="flex flex-col gap-4 sm:flex-row sm:items-stretch">
          {props.builtin ? (
            <div
              className="flex shrink-0 flex-col items-center justify-center"
              data-testid="bot-builtin-sprite"
            >
              <BotAvatar
                name={props.builtin.name}
                sprite={props.builtin.sprite}
                builtin={props.builtin.handle}
                className="size-16 rounded-xl"
              />
            </div>
          ) : (
            <div
              className="flex shrink-0 flex-col"
              data-testid="bot-sprite-field"
            >
              <BotSpritePicker
                input={props.input.sprite}
                label={tr("chat.bots.form.sprite")}
                fallback={
                  typeof values.handle === "string" && values.handle.trim()
                    ? BotSprites.fromSeed(values.handle.trim().toLowerCase())
                    : undefined
                }
              />
            </div>
          )}
          <div
            className="flex min-w-0 flex-1 flex-col gap-4"
            data-testid="bot-identity-fields"
          >
            <div data-testid="bot-handle">
              <Control
                input={props.input.handle}
                label={tr("chat.bots.form.handle")}
                description={
                  props.builtin
                    ? tr("chat.bots.form.builtinHandleHint")
                    : tr("chat.bots.form.handleHint")
                }
                icon={AtSign}
                disabled={!!props.builtin}
              />
            </div>
            <div data-testid="bot-name">
              <Control
                input={props.input.name}
                label={tr("chat.bots.form.name")}
                icon={Bot}
                disabled={!!props.builtin}
              />
            </div>
          </div>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div data-testid="bot-host">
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
          <div data-testid="bot-account">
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
          <div data-testid="bot-model">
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
          {!jobMode && (
            <div className="flex flex-col gap-1" data-testid="bot-source">
              <Control
                input={props.input.source}
                label={tr("chat.bots.form.source")}
                select
                items={sourceItems}
                icon={FolderGit2}
              />
              <p
                className="text-muted-foreground text-xs"
                data-testid="bot-source-notice"
              >
                {props.hasRepo
                  ? tr("chat.bots.form.sourceHint")
                  : tr("chat.bots.form.sourceNoRepo")}
              </p>
            </div>
          )}
        </div>
        {/* The tools it uses (#Q4430): a multi-select over the assistant's
            own names, empty meaning all of them. */}
        <div data-testid="bot-tools">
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
          custom={BotDialogPrePromptEditor}
        />
      </div>
      <DialogFooter className="mt-0">
        <Button type="button" variant="outlined" onClick={props.onClose}>
          {tr("chat.bots.form.cancel")}
        </Button>
        <Button type="submit" loading={loading} data-testid="bot-save">
          {tr("chat.bots.form.save")}
        </Button>
      </DialogFooter>
    </form>
  );
};

export const HOST_AGENT_PREFIX = "host:";

export default BotDialogAgentForm;
