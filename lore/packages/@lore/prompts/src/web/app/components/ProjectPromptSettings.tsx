import { Switch } from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import {
  SettingsHeading,
  SettingsRow,
  SettingsSection,
} from "@alepha/ui/settings";
import {
  agentSpecOf,
  formatReference,
  type PromptResource,
} from "@lore/core/schemas";
import { AgentQuotaBar, useAgentRunDefaults, useRank } from "@lore/core/web";
import { z } from "alepha";
import { useClient, useQuery } from "alepha/react";
import { useForm } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { useCallback, useRef } from "react";

import type { PromptController } from "../../../api/controllers/PromptController.ts";
import {
  accountPickValue,
  hostPickValue,
  modelsForHostAgent,
  parseAccountPick,
  mergedHostItem,
  signedInHostToolsOf,
} from "./run/agentRunOptions.ts";
import PromptTriggerForm from "./run/PromptTriggerForm.tsx";

export interface ProjectPromptSettingsProps {
  prompt: PromptResource;
  pages: Array<{ key: string; label: string }>;
  busy: boolean;
  /**
   * Saves the pins the multi select was set to, in the server's page order,
   * and says whether the server took them: refused ones put the select back
   * (#Q4580).
   */
  onPins: (pins: string[]) => Promise<boolean>;
  projectId: number;
  /**
   * The row the server answered for a trigger saved from the tab's form.
   */
  onTriggerSaved: (row: PromptResource) => void;
  onSwitch: (enabled: boolean) => void;
  /**
   * Saves the source the select was set to, and says whether the server
   * took it: a refused one puts the select back.
   */
  onSource: (source: PromptResource["source"]) => Promise<boolean>;
  /**
   * Saves where the prompt runs (`host`, `agentAccount`, `agent`, `model`),
   * returning whether the server took the change (#Q4879).
   */
  onWhere?: (patch: {
    host?: string | null;
    agentAccount?: string | null;
    agent?: string | null;
    model?: string | null;
  }) => Promise<boolean>;
  /**
   * Saves the chat agent handle that posts this prompt's reply into a `room`
   * arg (#Q4900), returning whether the server took the change.
   */
  onChatAgent?: (chatAgent: string | null) => Promise<boolean>;
  /**
   * Toggles whether this prompt is listed as a skill in chat sessions (#Q4901).
   */
  onChatSkill?: (chatSkill: boolean) => void;
  /**
   * Links the rules folio by reference, or clears it, and says whether the
   * server took it: a refused one puts the select back (#Q6672).
   */
  onRules?: (rules: string | null) => Promise<boolean>;
}

/**
 * A prompt's Settings tab (#Q4355), for `prompt:manage`: where it is pinned,
 * a multi select saved on change (#Q4580), and its source, a select saved on
 * change for a built-in and a custom prompt alike (#Q4409); then its
 * trigger in place, with its on/off switch and its form (#Q4581), where a
 * Trigger button opened a dialog. A custom prompt's words are edited from
 * the toolbar's Edit.
 *
 * Its rules folio is picked here too (#Q6672), from a search of the
 * project's text folios.
 *
 * It also says where its runs go (#Q4637): the Agent host and the agent
 * account it stores, or "Project default (<name>)", read from the
 * project's defaults, for a prompt that stores none.
 */
const ProjectPromptSettings = (props: ProjectPromptSettingsProps) => {
  const { tr } = useI18n();
  const { can } = useRank();
  const { prompt } = props;
  const api = useClient<PromptController>();
  const hasRoomArg = prompt.args.some((arg) => arg.type === "room");
  const bots = useQuery(
    {
      enabled: hasRoomArg,
      key: ["prompt-chat-agents", props.projectId],
      handler: () =>
        api.listPromptChatAgents({ params: { projectId: props.projectId } }),
      onError: () => {},
    },
    [api, props.projectId, hasRoomArg],
  );
  const defaults = useAgentRunDefaults(props.projectId, true);
  // `known` is false while the defaults are read, or when the reader may
  // not read the accounts: no name then, rather than a wrong "none".
  const projectDefault = (name: string | undefined, known: boolean) =>
    name
      ? tr("prompts.settings.projectDefault", { args: [name] })
      : known
        ? tr("prompts.settings.projectDefaultNone")
        : tr("prompts.settings.projectDefaultUnread");
  const triggered = prompt.on !== "manual";
  // The last source the server took, ahead of the refetch that brings it
  // back on `prompt`: a second pick made before that refetch lands is
  // compared with it, not with the stale prop, so it is never dropped.
  const taken = useRef(prompt.source);
  const seen = useRef(prompt.source);
  if (seen.current !== prompt.source) {
    seen.current = prompt.source;
    taken.current = prompt.source;
  }
  const form = useForm(
    {
      schema: z.object({ source: z.enum(["none", "read", "write"]) }),
      initialValues: { source: prompt.source },
      // Picking a row is the write: there is nothing to submit beside it.
      keepDirty: false,
      handler: async () => {},
      onChange: (_key, value) => {
        const next = value as PromptResource["source"];
        if (next === taken.current) return;
        void props.onSource(next).then((saved) => {
          if (saved) taken.current = next;
          // A refused source puts the select back on the one in force.
          else form.input.source.set(taken.current);
        });
      },
    },
    [prompt.name, prompt.source],
  );
  // The pins, a multi select saved on change like the source (#Q4580):
  // where a Pin button opened a dialog holding this one field.
  const keys = new Set(props.pages.map((page) => page.key));
  const pinned = prompt.pins.filter((key) => keys.has(key));
  const pinsKey = pinned.join(",");
  const takenPins = useRef(pinsKey);
  const seenPins = useRef(pinsKey);
  if (seenPins.current !== pinsKey) {
    seenPins.current = pinsKey;
    takenPins.current = pinsKey;
  }
  const pinsForm = useForm(
    {
      schema: z.object({ pins: z.array(z.text({ maxLength: 32 })).optional() }),
      initialValues: { pins: pinned },
      keepDirty: false,
      handler: async () => {},
      onChange: (_key, value) => {
        const picked = (value as string[] | undefined) ?? [];
        // In the server's page order, whatever order they were picked in.
        const next = props.pages
          .filter((page) => picked.includes(page.key))
          .map((page) => page.key);
        const nextKey = next.join(",");
        if (nextKey === takenPins.current) return;
        void props.onPins(next).then((saved) => {
          if (saved) takenPins.current = nextKey;
          else
            pinsForm.input.pins.set(
              takenPins.current ? takenPins.current.split(",") : [],
            );
        });
      },
    },
    [prompt.name, pinsKey],
  );

  // Host, Account (merging project accounts + `<Agent> (host)`), and Model
  // save-on-change selects (#Q4879, Review #259 Decision 1).
  const initialHost = prompt.host ?? "";
  const takenHost = useRef(initialHost);
  const seenHost = useRef(initialHost);
  if (seenHost.current !== initialHost) {
    seenHost.current = initialHost;
    takenHost.current = initialHost;
  }
  const hostForm = useForm(
    {
      schema: z.object({ host: z.text({ maxLength: 64 }).optional() }),
      initialValues: { host: initialHost },
      keepDirty: false,
      handler: async () => {},
      onChange: (_key, value) => {
        const next = (value as string | undefined) || "";
        if (next === takenHost.current || !props.onWhere) return;
        void props.onWhere({ host: next || null }).then((saved) => {
          if (saved) takenHost.current = next;
          else hostForm.input.host.set(takenHost.current);
        });
      },
    },
    [prompt.name, initialHost],
  );

  // Its machine, or Auto (#Q6755): every machine Auto may take, read as
  // one for the accounts and models it offers.
  const effectiveHostItem = prompt.host
    ? defaults.hosts?.find((it) => it.slug === prompt.host)
    : defaults.pool
      ? mergedHostItem(defaults.pool)
      : undefined;
  const signedInHostTools = signedInHostToolsOf(effectiveHostItem);

  const hostItems = [
    ...(defaults.hosts ?? []).map((host) => ({
      value: host.slug,
      label: host.slug,
    })),
    ...(prompt.host && !defaults.hosts?.some((h) => h.slug === prompt.host)
      ? [{ value: prompt.host, label: prompt.host }]
      : []),
  ];

  const zeroAccounts =
    defaults.accounts !== undefined && defaults.accounts.length === 0;
  // The host agent a run with no account takes (#Q4914): the project's
  // host agent default, else the host's first signed-in agent when the
  // project has no account (#Q4879).
  const hostDefault =
    defaults.defaultAgent ??
    (zeroAccounts ? signedInHostTools[0]?.name : undefined);
  const effectiveAgent =
    prompt.agent ??
    (prompt.agentAccount
      ? defaults.accounts?.find((a) => a.name === prompt.agentAccount)?.agent
      : defaults.defaultAccount
        ? defaults.accounts?.find((a) => a.name === defaults.defaultAccount)
            ?.agent
        : hostDefault);

  const initialAccount = prompt.agentAccount
    ? accountPickValue(prompt.agentAccount)
    : prompt.agent
      ? hostPickValue(prompt.agent)
      : "";
  const takenAccount = useRef(initialAccount);
  const seenAccount = useRef(initialAccount);
  if (seenAccount.current !== initialAccount) {
    seenAccount.current = initialAccount;
    takenAccount.current = initialAccount;
  }
  const accountForm = useForm(
    {
      schema: z.object({ account: z.text({ maxLength: 80 }).optional() }),
      initialValues: { account: initialAccount },
      keepDirty: false,
      handler: async () => {},
      onChange: (_key, value) => {
        const next = (value as string | undefined) || "";
        if (next === takenAccount.current || !props.onWhere) return;
        const parsed = parseAccountPick(next);
        const nextAgent = !next
          ? defaults.defaultAccount
            ? defaults.accounts?.find((a) => a.name === defaults.defaultAccount)
                ?.agent
            : hostDefault
          : (parsed.agent ??
            defaults.accounts?.find((a) => a.name === parsed.agentAccount)
              ?.agent);
        const nextModels = modelsForHostAgent(
          nextAgent,
          effectiveHostItem,
          false,
        );
        const clearModel =
          Boolean(prompt.model) &&
          Boolean(nextAgent) &&
          nextAgent !== effectiveAgent &&
          !nextModels.some((it) => it.value === prompt.model);
        const patch = {
          ...(!next
            ? { agentAccount: null, agent: null }
            : parsed.agent
              ? { agent: parsed.agent }
              : { agentAccount: parsed.agentAccount ?? null }),
          ...(clearModel ? { model: null } : {}),
        };
        void props.onWhere(patch).then((saved) => {
          if (saved) takenAccount.current = next;
          else accountForm.input.account.set(takenAccount.current);
        });
      },
    },
    [prompt.name, initialAccount],
  );

  const accountItems = [
    ...(defaults.accounts ?? []).map((account) => ({
      value: accountPickValue(account.name),
      label: account.name,
    })),
    ...signedInHostTools.map((tool) => ({
      value: hostPickValue(tool.name),
      label: tr("agents.hostOption", {
        args: [agentSpecOf(tool.name)?.name ?? tool.name],
      }),
    })),
    ...(prompt.agentAccount &&
    !defaults.accounts?.some((a) => a.name === prompt.agentAccount)
      ? [
          {
            value: accountPickValue(prompt.agentAccount),
            label: prompt.agentAccount,
          },
        ]
      : []),
    ...(prompt.agent && !signedInHostTools.some((t) => t.name === prompt.agent)
      ? [
          {
            value: hostPickValue(prompt.agent),
            label: tr("agents.hostOption", {
              args: [agentSpecOf(prompt.agent)?.name ?? prompt.agent],
            }),
          },
        ]
      : []),
  ];
  const accountClearLabel = defaults.defaultAccount
    ? projectDefault(defaults.defaultAccount, true)
    : hostDefault
      ? projectDefault(
          tr("agents.hostOption", {
            args: [agentSpecOf(hostDefault)?.name ?? hostDefault],
          }),
          true,
        )
      : projectDefault(undefined, defaults.accounts !== undefined);

  const activeHostTool = prompt.agent
    ? signedInHostTools.find((t) => t.name === prompt.agent)
    : !prompt.agentAccount && !defaults.defaultAccount && hostDefault
      ? signedInHostTools.find((t) => t.name === hostDefault)
      : undefined;

  const initialModel = prompt.model ?? "";
  const takenModel = useRef(initialModel);
  const seenModel = useRef(initialModel);
  if (seenModel.current !== initialModel) {
    seenModel.current = initialModel;
    takenModel.current = initialModel;
  }
  const modelForm = useForm(
    {
      schema: z.object({ model: z.text({ maxLength: 96 }).optional() }),
      initialValues: { model: initialModel },
      keepDirty: false,
      handler: async () => {},
      onChange: (_key, value) => {
        const next = (value as string | undefined) || "";
        if (next === takenModel.current || !props.onWhere) return;
        void props.onWhere({ model: next || null }).then((saved) => {
          if (saved) takenModel.current = next;
          else modelForm.input.model.set(takenModel.current);
        });
      },
    },
    [prompt.name, initialModel],
  );
  const baseModels = modelsForHostAgent(
    effectiveAgent,
    effectiveHostItem,
    false,
  );
  const modelItems = [
    ...baseModels,
    ...(prompt.model && !baseModels.some((it) => it.value === prompt.model)
      ? [{ value: prompt.model, label: prompt.model }]
      : []),
  ];

  const initialChatAgent = prompt.chatAgent ?? "";
  const takenChatAgent = useRef(initialChatAgent);
  const seenChatAgent = useRef(initialChatAgent);
  if (seenChatAgent.current !== initialChatAgent) {
    seenChatAgent.current = initialChatAgent;
    takenChatAgent.current = initialChatAgent;
  }
  const chatAgentForm = useForm(
    {
      schema: z.object({ chatAgent: z.text({ maxLength: 40 }).optional() }),
      initialValues: { chatAgent: initialChatAgent },
      keepDirty: false,
      handler: async () => {},
      onChange: (_key, value) => {
        const next = (value as string | undefined) || "";
        if (next === takenChatAgent.current || !props.onChatAgent) return;
        void props.onChatAgent(next || null).then((saved) => {
          if (saved) takenChatAgent.current = next;
          else chatAgentForm.input.chatAgent.set(takenChatAgent.current);
        });
      },
    },
    [prompt.name, initialChatAgent],
  );
  const chatAgentItems = [
    ...(bots.data?.items ?? []).map((agent) => ({
      value: agent.handle,
      label: `@${agent.handle} — ${agent.name}`,
    })),
    ...(prompt.chatAgent &&
    !bots.data?.items.some((a) => a.handle === prompt.chatAgent)
      ? [{ value: prompt.chatAgent, label: `@${prompt.chatAgent}` }]
      : []),
  ];

  // The rules folio (#Q6672), by reference. Searched on the server at every
  // keystroke: no list of a project's folios is ever whole.
  const mayReadFolios = can("folio:read");
  const linked = prompt.rules?.number;
  const initialRules =
    linked === undefined ? "" : formatReference("folio", linked);
  const linkedTitle = prompt.rules?.title;
  const takenRules = useRef(initialRules);
  const seenRules = useRef(initialRules);
  if (seenRules.current !== initialRules) {
    seenRules.current = initialRules;
    takenRules.current = initialRules;
  }
  const rulesForm = useForm(
    {
      schema: z.object({ rules: z.text({ maxLength: 32 }).optional() }),
      initialValues: { rules: initialRules },
      keepDirty: false,
      handler: async () => {},
      onChange: (_key, value) => {
        const next = (value as string | undefined) || "";
        if (next === takenRules.current || !props.onRules) return;
        void props.onRules(next || null).then((saved) => {
          if (saved) takenRules.current = next;
          else rulesForm.input.rules.set(takenRules.current);
        });
      },
    },
    [prompt.name, initialRules],
  );
  const linkedItem = initialRules
    ? [
        {
          value: initialRules,
          label: [initialRules, linkedTitle].filter(Boolean).join(" "),
        },
      ]
    : [];
  const findRules = useCallback(
    async (search: string, resolve?: string[]) => {
      if (resolve) return linkedItem;
      const found = await api.listPromptRulesFolios({
        params: { projectId: props.projectId },
        query: search ? { search } : {},
      });
      const items = found.items.map((it) => {
        const reference = formatReference("folio", it.number);
        return { value: reference, label: `${reference} ${it.title}` };
      });
      // The linked folio is always there to see and to clear.
      return search
        ? items
        : [...linkedItem, ...items.filter((it) => it.value !== initialRules)];
    },
    [api, props.projectId, initialRules, linkedTitle],
  );

  return (
    <div
      // The scroller spans the pane, so its bar sits at the pane's edge; the
      // column inside is the one Settings > Project uses (#Q5898).
      className="min-h-0 flex-1 overflow-auto"
      data-testid="prompt-page-settings"
    >
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-8 p-4 md:p-6">
        <SettingsSection>
          <SettingsRow
            label={tr("prompts.table.pins")}
            description={tr("prompts.pins.description")}
          >
            <Control
              input={pinsForm.input.pins}
              label=""
              disabled={props.busy}
              triggerClassName="w-full sm:w-64"
              items={props.pages.map((page) => ({
                value: page.key,
                label: tr(`prompts.page.${page.key}`, { default: page.label }),
              }))}
              clearLabel={tr("prompts.pins.none")}
              maxTriggerLength={30}
              countLabel={(count) =>
                tr("prompts.pins.count", { args: [String(count)] })
              }
              inputProps={{
                "aria-label": tr("prompts.table.pins"),
                "data-testid": "prompt-settings-pins",
              }}
            />
          </SettingsRow>
          <SettingsRow
            label={tr("prompts.source")}
            description={tr("prompts.source.description")}
          >
            <Control
              select
              input={form.input.source}
              label=""
              disabled={props.busy}
              triggerClassName="w-full sm:w-48"
              inputProps={{
                "aria-label": tr("prompts.source"),
                "data-testid": "prompt-settings-source",
              }}
              items={[
                { value: "none", label: tr("prompts.source.none") },
                { value: "read", label: tr("prompts.source.read") },
                { value: "write", label: tr("prompts.source.write") },
              ]}
            />
          </SettingsRow>
          <SettingsRow label={tr("prompts.rules")}>
            <Control
              select
              clearable
              input={rulesForm.input.rules}
              label=""
              disabled={props.busy || !mayReadFolios}
              triggerClassName="w-full sm:w-64"
              clearLabel={tr("prompts.rules.none")}
              searchable
              loaderThreshold={0}
              items={mayReadFolios ? findRules : linkedItem}
              inputProps={{
                "aria-label": tr("prompts.rules"),
                "data-testid": "prompt-settings-rules",
              }}
            />
          </SettingsRow>
          <SettingsRow label={tr("prompts.run.host")}>
            <Control
              select
              clearable
              input={hostForm.input.host}
              label=""
              disabled={props.busy}
              triggerClassName="w-full sm:w-64"
              clearLabel={tr("prompts.run.machine.auto")}
              items={hostItems}
              inputProps={{
                "aria-label": tr("prompts.run.host"),
                "data-testid": "prompt-settings-host",
              }}
            />
          </SettingsRow>
          <SettingsRow label={tr("prompts.run.account")}>
            <div className="flex w-full flex-col gap-1.5 sm:w-64">
              <Control
                select
                clearable
                input={accountForm.input.account}
                label=""
                disabled={props.busy}
                triggerClassName="w-full"
                clearLabel={accountClearLabel}
                items={accountItems}
                inputProps={{
                  "aria-label": tr("prompts.run.account"),
                  "data-testid": "prompt-settings-account",
                }}
              />
              {activeHostTool?.quota?.length ? (
                <div
                  className="flex items-center gap-2 text-xs"
                  data-testid="prompt-settings-quota"
                >
                  <AgentQuotaBar quota={activeHostTool.quota} />
                </div>
              ) : null}
            </div>
          </SettingsRow>
          <SettingsRow label={tr("prompts.run.model")}>
            <Control
              select
              clearable
              input={modelForm.input.model}
              label=""
              disabled={props.busy}
              triggerClassName="w-full sm:w-64"
              clearLabel={tr("prompts.run.model.default")}
              items={modelItems}
              inputProps={{
                "aria-label": tr("prompts.run.model"),
                "data-testid": "prompt-settings-model",
              }}
            />
          </SettingsRow>
          {hasRoomArg && (
            <SettingsRow
              label={tr("prompts.settings.bot")}
              description={tr("prompts.settings.bot.description")}
            >
              <Control
                select
                clearable
                input={chatAgentForm.input.chatAgent}
                label=""
                disabled={props.busy}
                triggerClassName="w-full sm:w-64"
                clearLabel={tr("prompts.settings.bot.default")}
                items={chatAgentItems}
                inputProps={{
                  "aria-label": tr("prompts.settings.bot"),
                  "data-testid": "prompt-settings-chat-agent",
                }}
              />
            </SettingsRow>
          )}
          <SettingsRow
            label={tr("prompts.settings.chatSkill")}
            description={tr("prompts.settings.chatSkill.description")}
          >
            <Switch
              checked={prompt.chatSkill !== false}
              disabled={props.busy}
              onCheckedChange={(value) => props.onChatSkill?.(value)}
              aria-label={tr("prompts.settings.chatSkill")}
              data-testid="prompt-settings-chat-skill"
            />
          </SettingsRow>
        </SettingsSection>
        <div
          className="flex flex-col gap-3"
          data-testid="prompt-settings-trigger"
        >
          <SettingsHeading
            title={tr("prompts.table.trigger")}
            description={tr("prompts.trigger.description")}
          />
          {triggered && (
            <SettingsSection>
              <SettingsRow
                label={tr(
                  prompt.enabled
                    ? "prompts.trigger.enabled"
                    : "prompts.trigger.disabled",
                )}
                description={tr("prompts.trigger.switch.description")}
              >
                <Switch
                  checked={prompt.enabled}
                  disabled={props.busy}
                  onCheckedChange={(value) => props.onSwitch(value)}
                  aria-label={tr(
                    prompt.enabled
                      ? "prompts.trigger.disable"
                      : "prompts.trigger.enable",
                  )}
                  data-testid="prompt-page-switch"
                />
              </SettingsRow>
            </SettingsSection>
          )}
          <PromptTriggerForm
            projectId={props.projectId}
            prompt={prompt}
            disabled={props.busy}
            onSaved={props.onTriggerSaved}
          />
        </div>
      </div>
    </div>
  );
};

export default ProjectPromptSettings;
