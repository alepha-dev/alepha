import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@alepha/ui";
import type { AssistantSessionResource } from "@lore/chat/schemas";
import { useI18n } from "alepha/react/i18n";
import { Check, ChevronDown, Cpu, FolderGit2, Server } from "lucide-react";

import { RUNNER_AGENT_ID } from "./useAssistantAgents.ts";

export interface AssistantSessionPillsProps {
  session?: AssistantSessionResource;
  draftOverrides?: {
    modelOverride?: string | null;
    sourceOverride?: "none" | "write" | null;
    hostOverride?: string;
  };
  hasConversation: boolean;
  locked: boolean;
  onSelectModel: (modelOverride: string | null) => void;
  onSelectSource: (sourceOverride: "none" | "write" | null) => void;
  onSelectMachine: (hostId: string) => void;
  /**
   * The member may open a session that writes (#Q6477).
   */
  canWrite: boolean;
}

/**
 * The session's model and `./src` source, beside `+` in `ChatInput`'s
 * `toolbarStart` slot (#Q5422):
 * - **Model pill**: a menu of `Default` and `session.availableModels`.
 * - **`./src` pill**: a menu of Read-only, Read-write (#Q6477) and no code,
 *   for an agent whose base source is `read`; locked when it is `none`.
 * - **Machine pill** (#Q6746): a menu of Auto and the project's machines,
 *   when it has two that chat or more; the others are listed with their
 *   reason. Auto names the machine it would take (#E274).
 *
 * They are picked before the first message, and are plain labels after it
 * (#Q6597). They are disabled while that first message is being sent.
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
      <FolderGit2 className="size-3 shrink-0" />
      <span>
        ./src: {effectiveSource === "write" ? "read-write" : effectiveSource}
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
          ? tr("assistant.machine.auto", {
              args: [machineSlug ?? tr("assistant.machine.none")],
            })
          : (machineSlug ?? tr("assistant.machine.none"))}
      </span>
    </>
  );

  if (props.hasConversation) {
    const label =
      "text-muted-foreground flex h-6 items-center gap-1 rounded-full px-2 text-xs";
    return (
      <div
        className="flex min-w-0 items-center gap-1"
        data-testid="assistant-session-pills"
      >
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
      </div>
    );
  }

  return (
    <div
      className="flex min-w-0 items-center gap-1"
      data-testid="assistant-session-pills"
    >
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
                className="text-muted-foreground h-6 max-w-36 gap-1 rounded-full px-2 text-xs font-normal"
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
                className="text-muted-foreground hover:text-foreground h-6 max-w-36 gap-1 rounded-full px-2 text-xs font-normal"
              />
            }
          >
            <Cpu className="size-3 shrink-0" />
            <span className="truncate">{modelLabel}</span>
            <ChevronDown className="size-3 shrink-0 opacity-60" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" side="top" className="min-w-44">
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
            {models.map((model) => (
              <DropdownMenuItem
                key={model.id}
                data-testid={`assistant-pill-model-${model.id}`}
                onClick={() => props.onSelectModel(model.id)}
              >
                <span className="flex-1 font-mono text-xs">{model.label}</span>
                {activeModelOverride === model.id && (
                  <Check className="text-primary size-3.5" />
                )}
              </DropdownMenuItem>
            ))}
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
                className="text-muted-foreground hover:text-foreground h-6 gap-1 rounded-full px-2 font-mono text-xs font-normal"
              />
            }
          >
            {sourceLabel}
            <ChevronDown className="size-3 shrink-0 opacity-60" />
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
              className="text-muted-foreground h-6 gap-1 rounded-full px-2 font-mono text-xs font-normal"
            >
              {sourceLabel}
            </Button>
          </TooltipTrigger>
          <TooltipContent>{sourceTooltip}</TooltipContent>
        </Tooltip>
      )}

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
                className="text-muted-foreground hover:text-foreground h-6 max-w-36 gap-1 rounded-full px-2 text-xs font-normal"
              />
            }
          >
            {machineLabel}
            {!props.locked && (
              <ChevronDown className="size-3 shrink-0 opacity-60" />
            )}
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" side="top" className="min-w-52">
            <DropdownMenuItem
              data-testid="assistant-pill-machine-auto"
              onClick={() => props.onSelectMachine("")}
            >
              <span className="flex-1">{tr("assistant.machine.autoHint")}</span>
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
    </div>
  );
};

export default AssistantSessionPills;
