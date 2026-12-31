import { Control } from "@alepha/ui/form";
import { ConfigSection } from "@alepha/ui/shell";
import {
  AGENT_MODELS,
  agentSpecOf,
  agentSupportsChat,
  BotSprites,
  DEFAULT_AGENT,
} from "@lore/core/schemas";
import { BotAvatar, useAgentRunDefaults } from "@lore/core/web";
import {
  type BaseInputField,
  useFormState,
  useFormValues,
} from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import {
  AtSign,
  Cpu,
  FolderGit2,
  KeyRound,
  Server,
  Wrench,
} from "lucide-react";

import type { BotResource } from "../../../../api/schemas/botResourceSchema.ts";
import BotPrePromptEditor from "./BotPrePromptEditor.tsx";
import BotSpritePicker from "./BotSpritePicker.tsx";

export interface BotFormProps {
  projectId: number;
  hasRepo: boolean;
  form: { submit: () => Promise<unknown> } & Parameters<typeof useFormState>[0];
  input: Record<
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
   * The built-in being edited (#E240): its name is read-only,
   * it shows its own sprite instead of the sprite picker, and a job-mode one
   * offers every agent (not only chat-capable ones) and no source, which
   * its prompts choose.
   */
  builtin?: Pick<BotResource, "handle" | "name" | "mode" | "sprite">;
  /**
   * Shown without `bot:manage`: every field disabled, nothing to save.
   */
  readOnly?: boolean;
}

/**
 * A bot's settings (#Q5863), as the sections of its page's `ConfigLayout`:
 * identity, engine, tools and persona, bound to the page's update form.
 */
const BotForm = (props: BotFormProps) => {
  const { tr } = useI18n();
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

  // Its own machine, else every Auto and Spare one (#E274): what any of
  // them has is offered.
  const engineHosts = selectedHost
    ? (defaults.hosts ?? []).filter(
        (host) => host.slug === selectedHost || host.id === selectedHost,
      )
    : (defaults.pool ?? []);
  const engineTools = engineHosts.flatMap((host) => host.tools ?? []);

  const hostRunnerItems = [
    ...new Set(
      engineTools
        .filter(
          (tool) =>
            tool.kind === "agent" &&
            tool.found &&
            !tool.error &&
            (jobMode || tool.messages) &&
            tool.signedIn !== false &&
            runsHere(tool.name),
        )
        .map((tool) => tool.name),
    ),
  ].map((name) => ({
    value: `${HOST_AGENT_PREFIX}${name}`,
    label: `${agentSpecOf(name)?.name ?? name} (host)`,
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

  const liveModels = [
    ...new Map(
      engineTools
        .filter(
          (tool) =>
            tool.kind === "agent" &&
            tool.name === effectiveAgent &&
            tool.found &&
            !tool.error,
        )
        .flatMap((tool) => tool.models ?? [])
        .map((model) => [model.id, model]),
    ).values(),
  ];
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
    <>
      <ConfigSection
        id="identity"
        title={tr("chat.bots.page.identity")}
        description={
          props.builtin
            ? tr("chat.bots.form.builtinNameHint")
            : tr("chat.bots.page.identityHint")
        }
        data-testid="bot-section-identity"
      >
        {props.builtin ? (
          <div data-testid="bot-builtin-sprite">
            <BotAvatar
              name={props.builtin.name}
              sprite={props.builtin.sprite}
              builtin={props.builtin.handle}
              className="size-16 rounded-xl"
            />
          </div>
        ) : (
          <div data-testid="bot-sprite-field">
            <BotSpritePicker
              input={props.input.sprite}
              label={tr("chat.bots.form.sprite")}
              disabled={props.readOnly}
              fallback={
                typeof values.name === "string" && values.name.trim()
                  ? BotSprites.fromSeed(values.name.trim().toLowerCase())
                  : undefined
              }
            />
          </div>
        )}
        <div data-testid="bot-name">
          <Control
            input={props.input.name}
            label={tr("chat.bots.form.name")}
            description={
              props.builtin ? undefined : tr("chat.bots.form.nameHint")
            }
            icon={AtSign}
            disabled={!!props.builtin || props.readOnly}
          />
        </div>
      </ConfigSection>
      <ConfigSection
        id="engine"
        title={tr("chat.bots.page.engine")}
        description={tr("chat.bots.page.engineHint")}
        data-testid="bot-section-engine"
      >
        <div className="grid gap-4 lg:grid-cols-2">
          <div data-testid="bot-host">
            <Control
              input={props.input.host}
              label={tr("chat.bots.form.host")}
              description={tr("chat.bots.form.hostHint")}
              select
              clearable
              clearLabel={tr("chat.bots.form.hostAuto")}
              items={hostItems}
              icon={Server}
              disabled={props.readOnly}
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
              disabled={props.readOnly}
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
              disabled={props.readOnly}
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
                disabled={props.readOnly}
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
      </ConfigSection>
      {/* The tools it uses (#Q4430): a multi-select over the assistant's
          own names, empty meaning all of them. */}
      <ConfigSection
        id="tools"
        title={tr("chat.bots.form.tools")}
        description={tr("chat.bots.form.toolsHint")}
        data-testid="bot-section-tools"
      >
        <div data-testid="bot-tools">
          <Control
            input={props.input.tools}
            label={tr("chat.bots.form.tools")}
            placeholder={tr("chat.bots.form.toolsPlaceholder")}
            countLabel={(count) =>
              tr("chat.bots.toolCount.other", { args: [String(count)] })
            }
            items={props.tools}
            icon={Wrench}
            disabled={props.readOnly}
          />
        </div>
      </ConfigSection>
      <ConfigSection
        id="persona"
        title={tr("chat.bots.form.prePrompt")}
        description={tr("chat.bots.form.prePromptHint")}
        data-testid="bot-section-persona"
      >
        {/* `Control` hands a custom field its value alone: read-only, the
            editor is drawn here. */}
        {props.readOnly ? (
          <BotPrePromptEditor value={values.prePrompt} readOnly />
        ) : (
          <Control
            input={props.input.prePrompt}
            label={tr("chat.bots.form.prePrompt")}
            custom={BotPrePromptEditor}
          />
        )}
      </ConfigSection>
    </>
  );
};

export const HOST_AGENT_PREFIX = "host:";

export default BotForm;
