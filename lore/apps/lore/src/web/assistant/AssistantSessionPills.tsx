import {
  Button,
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
import { Check, ChevronDown, Cpu, FolderGit2 } from "lucide-react";

import { RUNNER_AGENT_ID } from "./useAssistantAgents.ts";

export interface AssistantSessionPillsProps {
  session?: AssistantSessionResource;
  draftOverrides?: {
    modelOverride?: string | null;
    sourceOverride?: "none" | "write" | null;
  };
  hasConversation: boolean;
  locked: boolean;
  onSelectModel: (modelOverride: string | null) => void;
  onSelectSource: (sourceOverride: "none" | "write" | null) => void;
  /**
   * The member may open a session that writes (#Q6477).
   */
  canWrite: boolean;
}

/**
 * Per-conversation session override pills rendered beside `+` in
 * `ChatInput`'s `toolbarStart` slot (#Q5422):
 * - **Model pill**: switches between `Default` and `session.availableModels`.
 * - **`./src` pill**, for an agent whose base source is `read`: before the
 *   first message, a menu of Read-only, Read-write (#Q6477) and no code;
 *   after it, toggles `read` ↔ `none`, and a session that writes stays so.
 *   Locked when the base source is `none`.
 * Both are disabled while a turn is `running` or `paused`.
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
  const sourceReadOnly = baseSource !== "read";
  const effectiveSource: "write" | "read" | "none" = sourceReadOnly
    ? "none"
    : !props.hasConversation &&
        props.draftOverrides?.sourceOverride !== undefined
      ? (props.draftOverrides.sourceOverride ?? "read")
      : (session.sourceOverride ?? session.source);
  // Read-write is for good, from the first message.
  const writes = props.hasConversation && effectiveSource === "write";

  const lockTooltip = "Wait for the current turn to finish before changing";
  const sourceTooltip = sourceReadOnly
    ? "Source checkout is off for this agent"
    : writes
      ? tr("assistant.source.writeKept")
      : props.locked
        ? lockTooltip
        : `${
            effectiveSource === "read"
              ? "Disable ./src checkout for this conversation"
              : "Re-enable read-only ./src checkout"
          }. ${tr("assistant.source.writeLate")}`;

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

      {!props.hasConversation && !sourceReadOnly && !props.locked ? (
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
              disabled={sourceReadOnly || writes || props.locked}
              data-testid="assistant-pill-source"
              aria-pressed={effectiveSource !== "none"}
              className="text-muted-foreground hover:text-foreground h-6 gap-1 rounded-full px-2 font-mono text-xs font-normal"
              onClick={() =>
                props.onSelectSource(effectiveSource === "read" ? "none" : null)
              }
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

export default AssistantSessionPills;
