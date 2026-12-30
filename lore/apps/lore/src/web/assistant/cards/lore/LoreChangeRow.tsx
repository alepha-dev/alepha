import type { TraceLoreChange } from "@lore/core/schemas";
import { formatQuestSize } from "@lore/plan/web";
import { useI18n } from "alepha/react/i18n";
import type { ReactNode } from "react";

import LorePenCaret from "./LorePenCaret.tsx";
import LorePriority from "./LorePriority.tsx";
import { LoreWriting } from "./LoreWriting.ts";
import { useTypedLength } from "./useTypedLength.ts";

export interface LoreChangeRowProps {
  change: TraceLoreChange;
  writing: boolean;
  /**
   * The end of the text being written, for a field that is one.
   */
  tail?: string;
}

const LABELS = {
  title: "assistant.card.lore.field.title",
  area: "board.table.area",
  priority: "board.table.priority",
  size: "board.table.size",
  dueAt: "assistant.card.lore.field.dueAt",
  tags: "assistant.card.lore.field.tags",
  epic: "assistant.card.lore.field.epic",
  release: "assistant.card.lore.field.release",
  description: "assistant.card.lore.field.description",
  summary: "assistant.card.lore.field.summary",
  objectives: "quest.view.objectives",
  completionMessage: "assistant.card.lore.field.completionMessage",
} as const;

/**
 * One field an update changed: its name, what it was, what it is. A text
 * says how many lines came and went, the objectives how many of them.
 */
const LoreChangeRow = (props: LoreChangeRowProps) => {
  const { tr } = useI18n();
  const { change, writing } = props;
  const label = LABELS[change.field as keyof typeof LABELS];
  // The last line of a text, as it is written.
  const line = writing
    ? LoreWriting.plain((props.tail ?? "").split("\n").at(-1) ?? "")
    : undefined;
  const to = change.to ?? line ?? "";
  const typed = useTypedLength(to.length, writing && change.to !== undefined);
  const value = (text: string): ReactNode =>
    change.field === "priority" ? (
      <LorePriority priority={text} />
    ) : change.field === "size" ? (
      formatQuestSize(Number(text)) || text
    ) : (
      text
    );
  // A value drawn as its own mark comes whole; words come letter by letter.
  const words = change.field !== "priority" && change.field !== "size";
  return (
    <>
      <dt className="text-muted-foreground truncate">
        {label ? tr(label) : change.field}
      </dt>
      <dd
        data-testid="lore-change"
        data-field={change.field}
        // Two long values each take a line of their own.
        className="flex min-w-0 flex-wrap items-center gap-x-1.5"
      >
        {(change.added || change.removed) && (
          <span className="shrink-0 font-mono text-xs">
            {change.added ? (
              <span className="text-success-text">+{change.added}</span>
            ) : null}
            {change.added && change.removed ? " " : null}
            {change.removed ? (
              <span className="text-danger-text">−{change.removed}</span>
            ) : null}
          </span>
        )}
        {change.from !== undefined && (
          <del className="text-muted-foreground max-w-full min-w-0 truncate">
            {value(change.from)}
          </del>
        )}
        <span className="flex max-w-full min-w-0 items-center">
          {to !== "" && (
            <span
              className={
                change.to !== undefined
                  ? "min-w-0 truncate font-medium"
                  : "text-muted-foreground min-w-0 truncate"
              }
            >
              {change.to !== undefined && words
                ? to.slice(0, typed)
                : change.to !== undefined
                  ? value(to)
                  : to}
            </span>
          )}
          {writing && <LorePenCaret />}
        </span>
      </dd>
    </>
  );
};

export default LoreChangeRow;
