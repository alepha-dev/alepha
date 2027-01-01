import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@alepha/ui";
import type { AssistantSessionResource } from "@lore/chat/schemas";
import { agentSpecOf } from "@lore/core/schemas";
import { useI18n } from "alepha/react/i18n";
import { Check, ChevronDown, Cpu, FolderGit2, Server } from "lucide-react";

import { RUNNER_AGENT_ID } from "./useAssistantAgents.ts";

export interface AssistantSessionPillsProps {
  session?: AssistantSessionResource;
  draftOverrides?: {
    modelOverride?: string | null;
    sourceOverride?: "none" | "write" | null;
    hostOverride?: string;
    agentOverride?: string;
  };
  hasConversation: boolean;
  locked: boolean;
  /**
   * `agent` is the model's when it is not the bot's own: one signed in on
   * the machine (#Q6842).
   */
  onSelectModel: (modelOverride: string | null, agent?: string) => void;
  onSelectSource: (sourceOverride: "none" | "write" | null) => void;
  onSelectMachine: (hostId: string) => void;
  /**
   * The member may open a session that writes (#Q6477).
   */
  canWrite: boolean;
}

/**
 * The session's machine, model and `./src` source, in that order (#Q6837),
 * beside `+` in `ChatInput`'s `toolbarStart` slot (#Q5422):
 * - **Machine pill** (#Q6746): a menu of Auto and the project's machines,
 *   when it has two that chat or more; the others are listed with their
 *   reason. Auto's row names the machine it would take (#E274).
 * - **Model pill**: a menu of `Default` and `session.availableModels`, then,
 *   once the machine is known, those of the other agents signed in on it
 *   (`session.machineAgents`), each under its name (#Q6842).
 * - **`./src` pill**: a menu of Read-only, Read-write (#Q6477) and no code,
 *   for an agent whose base source is `read`; locked when it is `none`. It
 *   reads `ro`, `rw` or `none`, in full for a screen reader.
 *
 * They are picked before the first message, and are plain labels after it
 * (#Q6597). They are disabled while that first message is being sent.
 *
 * On a phone the three share the bar with the mic and Send: the machine and
 * the model give way, except a plain Auto, and the carets go.
 */
const AssistantSessionPills = (props: AssistantSessionPillsProps) => {
  const { tr } = useI18n();
  const session = props.session;
  // Every job-mode bot's session (`@runner`, `@lander`...) runs a prompt job,
  // which these pills do not narrow (#Q5703).
  if (!session || session.agent === RUNNER_AGENT_ID || session.hostJob)
    return null;

  const activeModelOverride =
    !props.hasConversation && props.draftOverrides?.modelOverride !== undefined
      ? props.draftOverrides.modelOverride
      : (session.modelOverride ?? null);

  const modelLabel =
    activeModelOverride ??
    (props.hasConversation ? session.model : undefined) ??
    session.defaultModel ??
    "Default";

  const models = session.availableModels ?? [];
  const machineAgents = session.machineAgents ?? [];
  const pickedAgent = props.hasConversation
    ? undefined
    : props.draftOverrides?.agentOverride;
  const agentName = (agent: string) => agentSpecOf(agent)?.name ?? agent;
  const modelRow = (model: { id: string; label: string }, agent?: string) => (
    <DropdownMenuItem
      key={model.id}
      data-testid={`assistant-pill-model-${agent ? `${agent}-` : ""}${model.id}`}
      onClick={() => props.onSelectModel(model.id, agent)}
    >
      <span className="flex-1 font-mono text-xs">{model.label}</span>
      {activeModelOverride === model.id && pickedAgent === agent && (
        <Check className="text-primary size-3.5" />
      )}
    </DropdownMenuItem>
  );
  const ownModels = (
    <>
      <DropdownMenuItem
        data-testid="assistant-pill-model-default"
        onClick={() => props.onSelectModel(null)}
      >
        <span className="flex-1">
          Default
          {session.defaultModel ? ` (${session.defaultModel})` : ""}
        </span>
        {activeModelOverride === null && (
          <Check className="text-primary size-3.5" />
        )}
      </DropdownMenuItem>
      {models.map((model) => modelRow(model))}
    </>
  );
  const baseSource = session.defaultSource;
  // An agent that reads no code has nothing to pick, in any session.
  const sourceReadOnly = baseSource !== "read";
  const effectiveSource: "write" | "read" | "none" = sourceReadOnly
    ? "none"
    : !props.hasConversation &&
        props.draftOverrides?.sourceOverride !== undefined
      ? (props.draftOverrides.sourceOverride ?? "read")
      : (session.sourceOverride ?? session.source);

  const lockTooltip = tr("assistant.pills.locked");
  const sourceTooltip = sourceReadOnly
    ? tr("assistant.source.off")
    : lockTooltip;

  const sourceLabel = (
    <>
      <FolderGit2 className="size-3 shrink-0 max-sm:hidden" />
      <span>
        ./src: <span aria-hidden="true">{SOURCE_SHORT[effectiveSource]}</span>
        <span className="sr-only">
          {tr(`assistant.source.${effectiveSource}`)}
        </span>
      </span>
    </>
  );
  const choices = [
    {
      source: "read",
      override: null,
      label: tr("assistant.source.read"),
      hint: tr("assistant.source.read.hint"),
      disabled: false,
    },
    {
      source: "write",
      override: "write",
      label: tr("assistant.source.write"),
      hint: props.canWrite
        ? tr("assistant.source.write.hint")
        : tr("assistant.source.write.denied"),
      disabled: !props.canWrite,
    },
    {
      source: "none",
      override: "none",
      label: tr("assistant.source.none"),
      hint: tr("assistant.source.none.hint"),
      disabled: false,
    },
  ] as const;

  const machines = session.machines ?? [];
  // Before the first message, no machine picked is Auto (#E274): the server
  // answers the machine it would take. After it, the session's own.
  const picked = props.hasConversation
    ? undefined
    : props.draftOverrides?.hostOverride || undefined;
  const auto = !props.hasConversation && !picked && !session.machinePicked;
  const machineId = picked ?? session.machineId;
  const machineSlug =
    machines.find((it) => it.id === machineId)?.slug ?? session.machineSlug;
  const machineLabel = machines.length > 0 && (
    <>
      <Server className="size-3 shrink-0" />
      <span className="truncate">
        {auto
          ? tr("assistant.machine.auto")
          : (machineSlug ?? tr("assistant.machine.none"))}
      </span>
    </>
  );

  if (props.hasConversation) {
    const label =
      "text-muted-foreground flex h-6 items-center gap-1 rounded-full px-2 text-xs max-sm:px-1.5";
    return (
      <div
        className="flex min-w-0 items-center gap-1 max-sm:gap-0"
        data-testid="assistant-session-pills"
      >
        {machineLabel && (
          <Tooltip>
            <TooltipTrigger
              render={<span className={cn(label, "max-w-36 min-w-0")} />}
              data-testid="assistant-pill-machine"
            >
              {machineLabel}
            </TooltipTrigger>
            <TooltipContent>
              {session.machinePicked
                ? tr("assistant.machine.fixed")
                : tr("assistant.machine.default")}
            </TooltipContent>
          </Tooltip>
        )}
        <Tooltip>
          <TooltipTrigger
            render={<span className={cn(label, "max-w-36 min-w-0")} />}
            data-testid="assistant-pill-model"
          >
            <Cpu className="size-3 shrink-0" />
            <span className="truncate">{modelLabel}</span>
          </TooltipTrigger>
          <TooltipContent>{tr("assistant.model.fixed")}</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger
            render={<span className={cn(label, "shrink-0 font-mono")} />}
            data-testid="assistant-pill-source"
          >
            {sourceLabel}
          </TooltipTrigger>
          <TooltipContent>
            {sourceReadOnly
              ? tr("assistant.source.off")
              : tr("assistant.source.fixed")}
          </TooltipContent>
        </Tooltip>
      </div>
    );
  }

  return (
    <div
      className="flex min-w-0 items-center gap-1 max-sm:gap-0"
      data-testid="assistant-session-pills"
    >
      {machineLabel && (
        <DropdownMenu>
          <DropdownMenuTrigger
            disabled={props.locked}
            render={
              <Button
                type="button"
                variant="minimal"
                size="xs"
                aria-label={tr("assistant.machine.pick")}
                data-testid="assistant-pill-machine"
                className={cn(
                  "text-muted-foreground hover:text-foreground h-6 max-w-36 gap-1 rounded-full px-2 text-xs font-normal max-sm:px-1.5",
                  !auto && "min-w-0 shrink",
                )}
              />
            }
          >
            {machineLabel}
            {!props.locked && (
              <ChevronDown className="size-3 shrink-0 opacity-60 max-sm:hidden" />
            )}
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" side="top" className="min-w-52">
            <DropdownMenuItem
              data-testid="assistant-pill-machine-auto"
              onClick={() => props.onSelectMachine("")}
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span>{tr("assistant.machine.autoHint")}</span>
                {auto && machineSlug && (
                  <span className="text-muted-foreground truncate text-xs">
                    {tr("assistant.machine.autoNow", { args: [machineSlug] })}
                  </span>
                )}
              </span>
              {auto && <Check className="text-primary size-3.5" />}
            </DropdownMenuItem>
            {machines.map((machine) => (
              <DropdownMenuItem
                key={machine.id}
                disabled={machine.blocked !== undefined}
                data-testid={`assistant-pill-machine-${machine.slug}`}
                onClick={() => props.onSelectMachine(machine.id)}
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate">{machine.slug}</span>
                  {machine.blocked && (
                    <span className="text-muted-foreground text-xs">
                      {tr(
                        machine.blocked === "offline"
                          ? "assistant.machine.offline"
                          : "assistant.machine.upgrade",
                      )}
                    </span>
                  )}
                </span>
                {!auto && machine.id === machineId && (
                  <Check className="text-primary size-3.5" />
                )}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}

      {props.locked ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant="minimal"
                size="xs"
                disabled
                data-testid="assistant-pill-model"
                className="text-muted-foreground h-6 max-w-36 min-w-0 shrink gap-1 rounded-full px-2 text-xs font-normal max-sm:px-1.5"
              />
            }
          >
            <Cpu className="size-3 shrink-0" />
            <span className="truncate">{modelLabel}</span>
          </TooltipTrigger>
          <TooltipContent>{lockTooltip}</TooltipContent>
        </Tooltip>
      ) : (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                type="button"
                variant="minimal"
                size="xs"
                data-testid="assistant-pill-model"
                className="text-muted-foreground hover:text-foreground h-6 max-w-36 min-w-0 shrink gap-1 rounded-full px-2 text-xs font-normal max-sm:px-1.5"
              />
            }
          >
            <Cpu className="size-3 shrink-0" />
            <span className="truncate">{modelLabel}</span>
            <ChevronDown className="size-3 shrink-0 opacity-60 max-sm:hidden" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" side="top" className="min-w-44">
            {machineAgents.length === 0 ? (
              ownModels
            ) : (
              <>
                {session.runner && !session.unavailable && (
                  <DropdownMenuGroup>
                    <DropdownMenuLabel>
                      {session.accountName
                        ? agentName(session.runner)
                        : `${agentName(session.runner)} (host)`}
                    </DropdownMenuLabel>
                    {ownModels}
                  </DropdownMenuGroup>
                )}
                {machineAgents.map((it) => (
                  <DropdownMenuGroup key={it.agent}>
                    <DropdownMenuLabel>
                      {agentName(it.agent)} (host)
                    </DropdownMenuLabel>
                    {it.models.map((model) => modelRow(model, it.agent))}
                  </DropdownMenuGroup>
                ))}
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}

      {!sourceReadOnly && !props.locked ? (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                type="button"
                variant="minimal"
                size="xs"
                data-testid="assistant-pill-source"
                className="text-muted-foreground hover:text-foreground h-6 gap-1 rounded-full px-2 font-mono text-xs font-normal max-sm:px-1.5"
              />
            }
          >
            {sourceLabel}
            <ChevronDown className="size-3 shrink-0 opacity-60 max-sm:hidden" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" side="top" className="w-72">
            {choices.map((choice) => (
              <DropdownMenuItem
                key={choice.source}
                disabled={choice.disabled}
                data-testid={`assistant-pill-source-${choice.source}`}
                onClick={() => props.onSelectSource(choice.override)}
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span>{choice.label}</span>
                  <span className="text-muted-foreground text-xs">
                    {choice.hint}
                  </span>
                </span>
                {effectiveSource === choice.source && (
                  <Check className="text-primary size-3.5" />
                )}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <Tooltip>
          {/* On a span: a disabled button takes no hover, and the tooltip is
              what says why it is. */}
          <TooltipTrigger render={<span className="inline-flex" />}>
            <Button
              type="button"
              variant="minimal"
              size="xs"
              disabled
              data-testid="assistant-pill-source"
              className="text-muted-foreground h-6 gap-1 rounded-full px-2 font-mono text-xs font-normal max-sm:px-1.5"
            >
              {sourceLabel}
            </Button>
          </TooltipTrigger>
          <TooltipContent>{sourceTooltip}</TooltipContent>
        </Tooltip>
      )}
    </div>
  );
};

/**
 * What the `./src` pill reads of a source.
 */
const SOURCE_SHORT = { write: "rw", read: "ro", none: "none" } as const;

export default AssistantSessionPills;
