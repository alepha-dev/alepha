import { useI18n } from "alepha/react/i18n";

export interface AssistantStartersProps {
  /**
   * The route's own questions, from `AssistantSuggestionRegistry`: Lore's
   * alone, a project's bot has none.
   */
  routeStarters: string[];
  /**
   * The bot reads the repository, in `./src` or in its worktree.
   */
  readsCode: boolean;
  /**
   * Fills the message box and focuses it, without sending.
   */
  onFillDraft: (text: string) => void;
}

/**
 * The questions a new session offers (#Q5956), as small chips under the
 * message box. A chip only fills the box. No `/skill` here: skills belong to
 * the job bots.
 */
const AssistantStarters = (props: AssistantStartersProps) => {
  const { tr } = useI18n();
  const starters = [
    ...props.routeStarters.map((text) => ({
      kind: "route",
      label: text,
      fill: text,
    })),
    ...(props.readsCode
      ? [
          {
            kind: "codebase",
            label: tr("assistant.starter.codebase"),
            fill: tr("assistant.starter.codebase.fill"),
          },
        ]
      : []),
  ];
  if (starters.length === 0) return null;
  return (
    <div
      data-testid="assistant-harness-starters"
      className="flex flex-wrap justify-center gap-2"
    >
      {starters.map((starter) => (
        <button
          key={starter.label}
          type="button"
          data-testid={`assistant-starter-${starter.kind}`}
          onClick={() => props.onFillDraft(starter.fill)}
          className="border-border text-muted-foreground hover:bg-hover hover:text-foreground focus-visible:ring-ring/50 rounded-full border px-3 py-1 text-xs transition-colors outline-none focus-visible:ring-3"
        >
          {starter.label}
        </button>
      ))}
    </div>
  );
};

export default AssistantStarters;
