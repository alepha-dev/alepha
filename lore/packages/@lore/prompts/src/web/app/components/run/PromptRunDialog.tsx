import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  useDialog,
} from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { agentSpecOf, type PromptResource } from "@lore/core/schemas";
import {
  AgentQuotaBar,
  currentProjectAtom,
  useAgentRunDefaults,
} from "@lore/core/web";
import { z } from "alepha";
import { useClient, useQuery, useStore } from "alepha/react";
import { useAuth } from "alepha/react/auth";
import { useForm, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { Link, useRouter } from "alepha/react/router";
import { Shuffle } from "lucide-react";
import { useEffect, useRef } from "react";

import type { PromptController } from "../../../../api/controllers/PromptController.ts";
import type { PromptHostAgent } from "../../../../api/schemas/promptHostAgentSchema.ts";
import {
  AUTO_HOST,
  accountPickValue,
  hostPickValue,
  mergedHostItem,
  modelsForHostAgent,
  parseAccountPick,
  signedInHostToolsOf,
} from "./agentRunOptions.ts";
import PromptArgSelect from "./PromptArgSelect.tsx";

export interface PromptRunDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: number;
  prompt: Pick<
    PromptResource,
    "name" | "title" | "args" | "host" | "agent" | "agentAccount"
  >;
  /**
   * `copy` renders the text; `run` starts a job, and asks the host.
   */
  mode: "copy" | "run";
  /**
   * The args the page or the row already gave: not asked again.
   */
  given?: Record<string, string>;
  /**
   * The Agent hosts a run may pick; Run is offered only with one.
   */
  hosts?: string[];
  /**
   * Each host's agent CLIs and whether each is signed in (#Q4504): the
   * Model select lists the models of the chosen host's signed-in ones.
   */
  agents?: PromptHostAgent[];
  /**
   * The title and the description, for words that are not a saved prompt
   * (a machine's alerts, #Q5854); absent, the prompt's.
   */
  heading?: { title: string; description: string };
  busy?: boolean;
  onSubmit: (body: {
    args: Record<string, string>;
    host?: string;
    agentAccount?: string;
    agent?: string;
    model?: string;
    /**
     * The member confirmed an option that needs it (#Q6102).
     */
    confirm?: boolean;
  }) => void;
}

/**
 * Copy or Run a prompt (#Q4280): one select per arg the page did not give,
 * listing only the items whose status the arg accepts (never free text),
 * and, for a run, the Machine, the agent account and, when the agent
 * has a known list (`AGENT_MODELS`), its model (#Q4504). The Machine opens
 * on Auto (#Q6755), a run that names no machine, which names the machine it
 * would take now or says the run would wait, unless the prompt names one;
 * each machine shows its free slots in the prompt's lane, and one that
 * cannot run it is disabled with the reason. On Auto the account and model
 * lists hold what any Auto or Spare machine offers. The account opens on
 * the project's default (#Q4637), or the prompt's own when it stores one;
 * the account is sent by name. With no agent account
 * in the project, a run cannot sign in: the dialog says so, links to
 * Settings > Accounts and offers no Run. Empty, the model is the
 * agent's default. The source is the prompt's. Shared with the pinned button and the spotlight (#Q4284).
 *
 * A member arg starts on the signed-in member (#Q4294), which is what the
 * server takes for a member left out, so the default is visible and one
 * click runs it. A choice with an option that needs a confirmation (#Q6102)
 * starts on its first one, the default, and a run taking such an option asks
 * once more, naming the item and the option. Only once the options say they are a member: a privileged
 * identity outside the project keeps an empty select.
 */
const PromptRunDialog = (props: PromptRunDialogProps) => {
  const { tr } = useI18n();
  const api = useClient<PromptController>();
  const dialog = useDialog();
  const me = useAuth().user?.id;
  const missing = props.prompt.args.filter((arg) => !props.given?.[arg.name]);
  // A page name another router declares: Settings is core's.
  const router = useRouter<any>();
  const [project] = useStore(currentProjectAtom);
  const defaults = useAgentRunDefaults(
    props.projectId,
    props.open && props.mode === "run",
  );
  const shape: Record<string, z.ZType> = {
    host: z.text({ maxLength: 64 }).optional(),
    agentAccount: z.text({ maxLength: 80 }).optional(),
    model: z.text({ maxLength: 120 }).optional(),
  };
  for (const arg of missing) {
    shape[`arg_${arg.name}`] =
      arg.type === "member" || arg.optional
        ? z.text({ maxLength: 120 }).optional()
        : z.text({ maxLength: 120 });
  }
  const form = useForm(
    {
      schema: z.object(shape) as never,
      initialValues: {
        host: props.prompt.host ?? AUTO_HOST,
        ...Object.fromEntries(
          missing
            .filter((arg) => arg.confirm?.length)
            .map((arg) => [`arg_${arg.name}`, arg.accepts?.[0]]),
        ),
      } as never,
      handler: async (values: Record<string, unknown>) => {
        const args: Record<string, string> = { ...props.given };
        for (const arg of missing) {
          const value = values[`arg_${arg.name}`];
          if (typeof value === "string" && value) args[arg.name] = value;
        }
        const confirm =
          props.mode === "run"
            ? props.prompt.args
                .filter((arg) => arg.confirm?.includes(args[arg.name] ?? ""))
                .map((arg) => args[arg.name])
            : [];
        if (confirm.length) {
          const subject = props.prompt.args.find(
            (arg) => arg.type !== "choice" && args[arg.name],
          );
          const value = subject && args[subject.name];
          const confirmed = await dialog.confirm({
            title: tr("prompts.run.confirm.title", {
              args: [
                props.prompt.title,
                (subject &&
                  options.data?.[subject.name]?.find((it) => it.value === value)
                    ?.label) ??
                  value ??
                  "",
                confirm.join(", "),
              ],
            }),
            confirmLabel: tr("prompts.run"),
          });
          if (!confirmed) return;
        }
        // `<agent>|<model>`, one of the chosen host's (#Q4504): the account
        // or host agent decides the agent, so only the model id is sent.
        const [, model] =
          props.mode === "run" && typeof values.model === "string"
            ? values.model.split("|")
            : [];
        const pickedAccount =
          props.mode === "run" && typeof values.agentAccount === "string"
            ? parseAccountPick(values.agentAccount)
            : {};
        props.onSubmit({
          args,
          // Auto is sent as `*`, so it wins over the machine the prompt
          // or its bot names (#Q6755).
          ...(props.mode === "run"
            ? {
                host:
                  typeof values.host === "string" && values.host
                    ? values.host
                    : AUTO_HOST,
              }
            : {}),
          ...(pickedAccount.agentAccount
            ? { agentAccount: pickedAccount.agentAccount }
            : {}),
          ...(pickedAccount.agent ? { agent: pickedAccount.agent } : {}),
          ...(model ? { model } : {}),
          ...(confirm.length ? { confirm: true } : {}),
        });
      },
    },
    [props.open, props.prompt.name],
  );
  const input = form.input as Record<string, never>;
  const values = useFormValues(form) as Record<string, unknown>;

  const chosenHost =
    typeof values.host === "string" && values.host ? values.host : AUTO_HOST;
  // On Auto, every machine Auto may take, read as one (#Q6755).
  const chosenHostItem =
    chosenHost === AUTO_HOST
      ? defaults.pool?.length
        ? mergedHostItem(defaults.pool)
        : undefined
      : defaults.hosts?.find((it) => it.slug === chosenHost);
  const signedInHostTools = signedInHostToolsOf(chosenHostItem);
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
  ];
  const zeroAccounts =
    defaults.accounts !== undefined && defaults.accounts.length === 0;
  // Only once the list is read: unreadable, the server takes the default.
  // A project with zero agent accounts can still run whenever the chosen host
  // offers any signed-in `<Agent> (host)` (#Q4879).
  const noAccount =
    props.mode === "run" &&
    zeroAccounts &&
    !defaults.loading &&
    signedInHostTools.length === 0;

  // The host and the account/agent open on what the prompt stores, else on
  // the project's defaults (falling back to the host's signed-in agent only
  // when the project genuinely has zero accounts), once read; a field already
  // picked stays.
  const startHost =
    props.prompt.host &&
    (defaults.hosts === undefined ||
      defaults.hosts.some((it) => it.slug === props.prompt.host))
      ? props.prompt.host
      : AUTO_HOST;
  const startAccount = (() => {
    if (
      props.prompt.agentAccount &&
      defaults.accounts?.some((it) => it.name === props.prompt.agentAccount)
    ) {
      return accountPickValue(props.prompt.agentAccount);
    }
    if (
      props.prompt.agent &&
      signedInHostTools.some((it) => it.name === props.prompt.agent)
    ) {
      return hostPickValue(props.prompt.agent);
    }
    // The project's default is a host agent (#Q4914): picked when this
    // host offers it signed in, else left to the server, which says why
    // it cannot run, never swapped for an account.
    if (defaults.defaultAgent) {
      return signedInHostTools.some((it) => it.name === defaults.defaultAgent)
        ? hostPickValue(defaults.defaultAgent)
        : undefined;
    }
    if (
      defaults.defaultAccount &&
      defaults.accounts?.some((it) => it.name === defaults.defaultAccount)
    ) {
      return accountPickValue(defaults.defaultAccount);
    }
    if (defaults.accounts?.[0]) {
      return accountPickValue(defaults.accounts[0].name);
    }
    if (zeroAccounts && signedInHostTools[0]) {
      return hostPickValue(signedInHostTools[0].name);
    }
    return undefined;
  })();
  // `keepDirty` keeps a field the reader picked meanwhile.
  useEffect(() => {
    if (props.mode !== "run") return;
    const current = form.currentValues as Record<string, unknown>;
    if (current.host === startHost && current.agentAccount === startAccount) {
      return;
    }
    form.setInitialValues(
      { ...current, host: startHost, agentAccount: startAccount } as never,
      { keepDirty: true },
    );
  }, [form, startHost, startAccount]);

  // Switching hosts drops a host-login pick that the new host does not offer,
  // and restores the zero-account default when switching back to a host that
  // offers a signed-in agent.
  const currentAccountValue =
    typeof values.agentAccount === "string" ? values.agentAccount : "";
  const accountOptionsKey = accountItems.map((it) => it.value).join(",");
  const prevHost = useRef(chosenHost);
  useEffect(() => {
    const hostChanged = prevHost.current !== chosenHost;
    prevHost.current = chosenHost;
    if (props.mode !== "run" || defaults.loading) return;
    if (
      (hostChanged && !currentAccountValue && startAccount) ||
      (currentAccountValue &&
        !accountItems.some((it) => it.value === currentAccountValue))
    ) {
      (
        form.input as Record<string, { set: (next: string) => void }>
      ).agentAccount?.set(startAccount ?? "");
    }
  }, [
    chosenHost,
    currentAccountValue,
    accountOptionsKey,
    startAccount,
    defaults.loading,
  ]);

  const activePick = parseAccountPick(currentAccountValue || startAccount);
  const selectedHostTool = activePick.agent
    ? signedInHostTools.find((it) => it.name === activePick.agent)
    : undefined;
  const selectedAgent =
    activePick.agent ??
    (activePick.agentAccount
      ? defaults.accounts?.find((it) => it.name === activePick.agentAccount)
          ?.agent
      : undefined) ??
    (props.agents ?? []).find(
      (it) => chosenHost === AUTO_HOST || it.host === chosenHost,
    )?.agent;

  // Live host `tool.models` for the selected agent (only when the chosen host
  // runs that agent), falling back to static `AGENT_MODELS` (#Q4504, #Q4879).
  const chosenHostAgents =
    chosenHostItem?.agents ??
    (props.agents ?? [])
      .filter((it) => chosenHost === AUTO_HOST || it.host === chosenHost)
      .map((it) => it.agent);
  const models =
    selectedAgent && chosenHostAgents.includes(selectedAgent)
      ? modelsForHostAgent(selectedAgent, chosenHostItem, true)
      : [];
  const modelValuesKey = models.map((it) => it.value).join(",");
  // The select follows the host and selected agent: a model no longer offered goes.
  const picked = typeof values.model === "string" ? values.model : "";
  useEffect(() => {
    if (picked && !models.some((it) => it.value === picked)) {
      (
        form.input as Record<string, { set: (next: string) => void }>
      ).model?.set("");
    }
  }, [chosenHost, selectedAgent, picked, modelValuesKey]);
  // Where the run would go (#Q6755): the machine Auto would take now, and
  // each machine's free slots in the prompt's lane, read when the dialog
  // opens and again when the account changes, since the agent decides which
  // machines fit. A hint: a slot may be taken meanwhile.
  const lane =
    (props.prompt as { source?: string }).source === "write" ? "write" : "read";
  const placement = useQuery(
    {
      enabled: props.open && props.mode === "run",
      key: [
        "prompt-hosts",
        props.projectId,
        lane,
        activePick.agent ?? "",
        activePick.agentAccount ?? "",
      ],
      keepPreviousData: true,
      handler: () =>
        api.listPromptHosts({
          params: { projectId: props.projectId },
          query: {
            lane,
            ...(activePick.agent ? { agent: activePick.agent } : {}),
            ...(activePick.agentAccount
              ? { agentAccount: activePick.agentAccount }
              : {}),
          },
        }),
      onError: () => {},
    },
    [
      api,
      props.open,
      props.projectId,
      lane,
      activePick.agent,
      activePick.agentAccount,
    ],
  );
  const auto = placement.data?.auto;
  const machineItems = [
    {
      value: AUTO_HOST,
      label: tr("prompts.run.machine.auto"),
      icon: <Shuffle className="size-3.5" />,
      ...(auto?.machine
        ? { hint: tr("prompts.run.machine.next", { args: [auto.machine] }) }
        : auto?.waits
          ? { hint: tr("prompts.run.machine.wouldWait") }
          : {}),
    },
    // Every machine, By name ones included: this is where they are picked.
    // A full one is not disabled, a run may wait for it.
    ...(
      placement.data?.items ?? (props.hosts ?? []).map((host) => ({ host }))
    ).map((item) => {
      const it = item as {
        host: string;
        slots?: { free: number; total: number };
        online?: boolean;
        refusal?: string;
      };
      return {
        value: it.host,
        label: it.host,
        disabled: Boolean(it.refusal),
        ...(it.refusal
          ? { hint: it.refusal }
          : it.online === false
            ? { hint: tr("prompts.run.machine.offline") }
            : it.slots
              ? {
                  hint: tr("prompts.run.machine.free", {
                    args: [String(it.slots.free), String(it.slots.total)],
                  }),
                }
              : {}),
      };
    }),
  ];

  // The options of every missing arg, read once the dialog opens.
  const options = useQuery(
    {
      enabled: props.open && missing.length > 0,
      key: ["prompt-arg-options", props.projectId, props.prompt.name],
      handler: async () =>
        Object.fromEntries(
          await Promise.all(
            missing.map(async (arg) => [
              arg.name,
              (
                await api.listPromptArgOptions({
                  params: {
                    projectId: props.projectId,
                    name: props.prompt.name,
                    arg: arg.name,
                  },
                })
              ).items,
            ]),
          ),
        ) as Record<string, Array<{ value: string; label: string }>>,
    },
    [api, props.open, props.projectId, props.prompt.name],
  );

  // Once the options are in, a member arg nobody picked yet starts on the
  // signed-in member, and every other field keeps what it holds.
  useEffect(() => {
    if (!me || !options.data) return;
    const values: Record<string, unknown> = { ...form.currentValues };
    let changed = false;
    for (const arg of missing) {
      const key = `arg_${arg.name}`;
      if (arg.type !== "member" || values[key]) continue;
      if (!options.data[arg.name]?.some((it) => it.value === me)) continue;
      values[key] = me;
      changed = true;
    }
    if (changed) form.setInitialValues(values, { keepDirty: true });
  }, [form, me, options.data]);

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="sm:max-w-lg" data-testid="prompt-run-dialog">
        <DialogHeader>
          <DialogTitle>
            {props.heading?.title ??
              (props.mode === "run"
                ? tr("prompts.run.title", { args: [props.prompt.title] })
                : tr("prompts.copy.title", { args: [props.prompt.title] }))}
          </DialogTitle>
          {/* A run asks no sentence of its own (#Q6755). */}
          {(props.heading?.description || props.mode !== "run") && (
            <DialogDescription>
              {props.heading?.description ?? tr("prompts.copy.description")}
            </DialogDescription>
          )}
        </DialogHeader>
        <form {...form.props} className="flex flex-col gap-3">
          {missing.map((arg) => (
            <PromptArgSelect
              key={arg.name}
              input={input[`arg_${arg.name}`]}
              label={tr(`prompts.arg.${arg.type}`)}
              items={options.data?.[arg.name] ?? []}
              disabled={props.busy || options.loading}
            />
          ))}
          {props.mode === "run" && (
            <Control
              input={input.host}
              label={tr("prompts.run.host")}
              select
              items={machineItems}
              disabled={props.busy}
              inputProps={{ "data-testid": "prompt-run-machine" }}
            />
          )}
          {props.mode === "run" && accountItems.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <Control
                input={input.agentAccount}
                label={tr("prompts.run.account")}
                select
                clearable={defaults.accounts === undefined}
                clearLabel={
                  defaults.accounts === undefined
                    ? tr("prompts.settings.projectDefaultUnread")
                    : undefined
                }
                items={accountItems}
                disabled={props.busy}
                inputProps={{ "data-testid": "prompt-run-account" }}
              />
              {selectedHostTool?.quota?.length ? (
                <div
                  className="flex items-center gap-2 text-xs"
                  data-testid="prompt-run-quota"
                >
                  <AgentQuotaBar quota={selectedHostTool.quota} />
                </div>
              ) : null}
            </div>
          )}
          {noAccount && (
            <p
              className="text-muted-foreground text-sm"
              data-testid="prompt-run-no-account"
            >
              {tr("prompts.run.noAccount")}{" "}
              {project?.slug && (
                <Link
                  href={router.path("projectSettingsAccounts", {
                    params: { projectSlug: project.slug },
                  })}
                  className="text-foreground underline underline-offset-2"
                  onClick={() => props.onOpenChange(false)}
                >
                  {tr("prompts.run.noAccount.link")}
                </Link>
              )}
            </p>
          )}
          {props.mode === "run" && models.length > 0 && (
            <Control
              input={input.model}
              label={tr("prompts.run.model")}
              select
              clearable
              clearLabel={tr("prompts.run.model.default")}
              items={models}
              disabled={props.busy}
              data-testid="prompt-run-model"
            />
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outlined"
              onClick={() => props.onOpenChange(false)}
              disabled={props.busy}
            >
              {tr("prompts.cancel")}
            </Button>
            <Button
              type="submit"
              // The kit's spinner while the run (or the copy) is in flight
              // (#Q4505): starting a job takes seconds, and a still button
              // read as broken.
              loading={props.busy}
              disabled={noAccount}
              data-testid="prompt-run-submit"
            >
              {props.mode === "run" ? tr("prompts.run") : tr("prompts.copy")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

export default PromptRunDialog;
