import { cn } from "@alepha/ui";
import type { AssistantSessionResource } from "@lore/chat/schemas";
import { FolderGit2, Sparkles } from "lucide-react";
import type { ReactNode } from "react";

export interface AssistantHarnessEmptyProps {
  portrait: ReactNode;
  name: string;
  session?: AssistantSessionResource;
  /**
   * Effective source mode, reflecting any pre-turn-1 `./src` override.
   */
  effectiveSource: "write" | "read" | "none";
  /**
   * Route starters from `AssistantSuggestionRegistry` (empty for project agents).
   */
  routeStarters: string[];
  /**
   * Fills `AssistantComposer` and focuses the textarea without sending.
   */
  onFillDraft: (text: string) => void;
  testId?: string;
}

interface StarterCard {
  key: string;
  badge?: string;
  title: string;
  description?: string;
  fill: string;
  kind: "skill" | "route" | "codebase";
}

const MAX_SKILLS = 4;
const MAX_CARDS = 6;

/**
 * Rich expanded-harness empty state (#Q5423): agent portrait, name, Bay
 * session summary (`Backed by <runner> on <machine> · <source mode>`), and a
 * 2-column grid of at most 6 starter cards (up to 4 chat skills, route
 * starters, and `"Explore the codebase"` when effective source is `read`).
 * Clicking a card fills the composer without sending.
 */
const AssistantHarnessEmpty = (props: AssistantHarnessEmptyProps) => {
  const session = props.session;
  const runner = session?.runner;
  const machine = session?.machineSlug;
  const sourceLabel =
    props.effectiveSource === "write"
      ? "git worktree (write)"
      : props.effectiveSource === "read"
        ? "read-only ./src"
        : "no ./src";

  const summary =
    runner && machine
      ? `Backed by ${runner} on ${machine} · ${sourceLabel}`
      : runner
        ? `Backed by ${runner} · ${sourceLabel}`
        : machine
          ? `On ${machine} · ${sourceLabel}`
          : undefined;

  const cards: StarterCard[] = [];
  for (const skill of (session?.skills ?? []).slice(0, MAX_SKILLS)) {
    cards.push({
      key: `skill:${skill.name}`,
      badge: `/${skill.name}`,
      title: skill.name,
      description: skill.description.trim() || undefined,
      fill: `/${skill.name} `,
      kind: "skill",
    });
  }
  for (const starter of props.routeStarters) {
    cards.push({
      key: `route:${starter}`,
      title: starter,
      fill: starter,
      kind: "route",
    });
  }
  if (props.effectiveSource === "read") {
    cards.push({
      key: "codebase",
      title: "Explore the codebase",
      description: "Inspect the repository mounted read-only in ./src",
      fill: "Explore the codebase in ./src and summarize its structure.",
      kind: "codebase",
    });
  }
  const visibleCards = cards.slice(0, MAX_CARDS);

  return (
    <div
      data-testid={props.testId ?? "assistant-harness-empty"}
      className="mx-auto flex w-full max-w-2xl flex-col items-center gap-6 px-4 py-6 text-center"
    >
      <div className="flex flex-col items-center gap-2.5">
        {props.portrait}
        <h2 className="text-lg font-semibold tracking-tight">{props.name}</h2>
        {summary && (
          <p
            data-testid="assistant-harness-empty-summary"
            className="text-muted-foreground text-xs"
          >
            {summary}
          </p>
        )}
      </div>

      {visibleCards.length > 0 && (
        <div
          data-testid="assistant-harness-starters"
          className="grid w-full grid-cols-1 gap-2.5 text-left sm:grid-cols-2"
        >
          {visibleCards.map((card) => (
            <button
              key={card.key}
              type="button"
              data-testid={`assistant-starter-${card.kind}`}
              onClick={() => props.onFillDraft(card.fill)}
              className={cn(
                "border-border bg-card hover:bg-hover-weak hover:border-foreground/20 group flex flex-col gap-1 rounded-xl border p-3.5 text-left transition-colors",
              )}
            >
              <div className="flex items-center gap-2">
                {card.badge ? (
                  <span className="bg-primary/10 text-primary rounded px-1.5 py-0.5 font-mono text-xs font-medium">
                    {card.badge}
                  </span>
                ) : card.kind === "codebase" ? (
                  <FolderGit2 className="text-muted-foreground size-3.5 shrink-0" />
                ) : (
                  <Sparkles className="text-muted-foreground size-3.5 shrink-0" />
                )}
                {!card.badge && (
                  <span className="text-sm font-medium">{card.title}</span>
                )}
              </div>
              {card.description && (
                <p className="text-muted-foreground line-clamp-2 text-xs">
                  {card.description}
                </p>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

export default AssistantHarnessEmpty;
