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
import { Check, ChevronDown, Cpu, FolderGit2 } from "lucide-react";

import { RUNNER_AGENT_ID } from "./useAssistantAgents.ts";

export interface AssistantSessionPillsProps {
  session?: AssistantSessionResource;
  draftOverrides?: {
    modelOverride?: string | null;
    sourceOverride?: "none" | null;
  };
  hasConversation: boolean;
  locked: boolean;
  onSelectModel: (modelOverride: string | null) => void;
  onSelectSource: (sourceOverride: "none" | null) => void;
}

/**
 * Narrow-only per-conversation session override pills rendered beside `+` in
 * `ChatInput`'s `toolbarStart` slot (#Q5422):
 * - **Model pill**: switches between `Default` and `session.availableModels`.
 * - **`./src` pill**: toggles `read` ↔ `none` when the agent's base source is
 *   `read`; stays read-only when base source is `none`.
 * Both are disabled while a turn is `running` or `paused`.
 */
const AssistantSessionPills = (props: AssistantSessionPillsProps) => {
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
  const effectiveSource: "read" | "none" = sourceReadOnly
    ? "none"
    : !props.hasConversation &&
        props.draftOverrides?.sourceOverride !== undefined
      ? props.draftOverrides.sourceOverride === "none"
        ? "none"
        : "read"
      : session.sourceOverride === "none"
        ? "none"
        : session.source === "read"
          ? "read"
          : "none";

  const lockTooltip = "Wait for the current turn to finish before changing";
  const sourceTooltip = sourceReadOnly
    ? "Source checkout is off for this agent"
    : props.locked
      ? lockTooltip
      : effectiveSource === "read"
        ? "Disable ./src checkout for this conversation"
        : "Re-enable read-only ./src checkout";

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

      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              type="button"
              variant="minimal"
              size="xs"
              disabled={sourceReadOnly || props.locked}
              data-testid="assistant-pill-source"
              aria-pressed={effectiveSource === "read"}
              className="text-muted-foreground hover:text-foreground h-6 gap-1 rounded-full px-2 font-mono text-xs font-normal"
              onClick={() => {
                if (sourceReadOnly || props.locked) return;
                props.onSelectSource(
                  effectiveSource === "read" ? "none" : null,
                );
              }}
            />
          }
        >
          <FolderGit2 className="size-3 shrink-0" />
          <span>./src: {effectiveSource}</span>
        </TooltipTrigger>
        <TooltipContent>{sourceTooltip}</TooltipContent>
      </Tooltip>
    </div>
  );
};

export default AssistantSessionPills;
