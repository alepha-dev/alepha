import type { AiChatToolStep } from "@alepha/ui/ai";
import {
  type JobChildCardContext,
  JobChildCardRegistry,
  type JobChildCardStep,
} from "@lore/core/web";
import { useInject } from "alepha/react";
import { Fragment, type ReactNode } from "react";

/**
 * Evaluates every provider registered on `JobChildCardRegistry` (e.g.
 * `@lore/build`'s child CI cards) and merges their step cards and fallback
 * cards for `AiChatPanel` (#E236, #Q5599).
 *
 * A step a provider draws a card for is a card of its own in the thread, in
 * its place: the session reads as text, folded runs of plain calls, and
 * cards, each new one below the last. A card is never drawn inside a run.
 *
 * The registry freezes at boot, so iterating `entries()` runs a fixed sequence
 * of hooks on every render.
 */
export const useJobChildCards = (
  context: JobChildCardContext,
): {
  renderToolCard: ((step: AiChatToolStep) => ReactNode) | undefined;
  renderAfterItems: ReactNode;
} => {
  const registry = useInject(JobChildCardRegistry);
  const entries = registry.entries();
  const renderers = entries.map((entry) => ({
    key: entry.key,
    renderer: entry.useCards(context),
  }));

  if (renderers.length === 0 || context.hostJobIds.length === 0) {
    return { renderToolCard: undefined, renderAfterItems: null };
  }

  // The trace hands back its own step, which knows no card: renderers get
  // the session's step of the same id, with its kind, timing and card
  // (#Q5774).
  const stepsById = new Map<string, JobChildCardStep>();
  for (const step of context.toolSteps) {
    if (step.id) stepsById.set(step.id, step);
  }

  const renderToolCard = (traceStep: AiChatToolStep): ReactNode => {
    // The trace's own `card` is untyped: a step the session does not know
    // goes to the renderers without one.
    const { card: _untyped, ...bare } = traceStep;
    const step: JobChildCardStep =
      (traceStep.id ? stepsById.get(traceStep.id) : undefined) ?? bare;
    const parts: ReactNode[] = [];
    for (const item of renderers) {
      // Folded: only a step that matters to the reader draws a card.
      const node = item.renderer.renderForStep(step, { folded: true });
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
    renderToolCard,
    renderAfterItems: fallbackParts.length > 0 ? <>{fallbackParts}</> : null,
  };
};
