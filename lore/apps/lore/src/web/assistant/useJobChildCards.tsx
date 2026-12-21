import type { AiChatToolExtraContext, AiChatToolStep } from "@alepha/ui/ai";
import {
  type JobChildCardContext,
  JobChildCardRegistry,
  type JobChildCardStep,
} from "@lore/core/web";
import { useInject } from "alepha/react";
import { Fragment, type ReactNode } from "react";

/**
 * Evaluates every provider registered on `JobChildCardRegistry` (e.g.
 * `@lore/build`'s child CI cards) and merges their step-anchored extras and
 * fallback cards for `AiChatPanel` (#E236, #Q5599).
 *
 * The registry freezes at boot, so iterating `entries()` runs a fixed sequence
 * of hooks on every render.
 */
export const useJobChildCards = (
  context: JobChildCardContext,
): {
  renderToolExtra:
    | ((step: AiChatToolStep, context: AiChatToolExtraContext) => ReactNode)
    | undefined;
  renderAfterItems: ReactNode;
} => {
  const registry = useInject(JobChildCardRegistry);
  const entries = registry.entries();
  const renderers = entries.map((entry) => ({
    key: entry.key,
    renderer: entry.useCards(context),
  }));

  if (renderers.length === 0 || context.hostJobIds.length === 0) {
    return { renderToolExtra: undefined, renderAfterItems: null };
  }

  // The trace hands back its own step, which knows no card: renderers get
  // the session's step of the same id, with its kind, timing and card
  // (#Q5774).
  const stepsById = new Map<string, JobChildCardStep>();
  for (const step of context.toolSteps) {
    if (step.id) stepsById.set(step.id, step);
  }

  const renderToolExtra = (
    traceStep: AiChatToolStep,
    placement: AiChatToolExtraContext,
  ): ReactNode => {
    // The trace's own `card` is untyped: a step the session does not know
    // goes to the renderers without one.
    const { card: _untyped, ...bare } = traceStep;
    const step: JobChildCardStep =
      (traceStep.id ? stepsById.get(traceStep.id) : undefined) ?? bare;
    const parts: ReactNode[] = [];
    for (const item of renderers) {
      const node = item.renderer.renderForStep(step, placement);
      if (node !== null && node !== undefined) {
        parts.push(<Fragment key={item.key}>{node}</Fragment>);
      }
    }
    return parts.length > 0 ? <>{parts}</> : null;
  };

  const fallbackParts: ReactNode[] = [];
  for (const item of renderers) {
    const node = item.renderer.renderFallback();
    if (node !== null && node !== undefined) {
      fallbackParts.push(<Fragment key={item.key}>{node}</Fragment>);
    }
  }

  return {
    renderToolExtra,
    renderAfterItems: fallbackParts.length > 0 ? <>{fallbackParts}</> : null,
  };
};
