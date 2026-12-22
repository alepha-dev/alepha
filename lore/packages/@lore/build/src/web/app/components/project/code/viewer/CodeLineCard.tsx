import { TimeAgo } from "@alepha/ui";
import { createPortal } from "react-dom";

import type { CodeLogEntry } from "../../../../../../api/schemas/codeLogEntrySchema.ts";
import CodeAuthor, { codeAuthorName } from "../parts/CodeAuthor.tsx";
import CodeQuestStatus from "../parts/CodeQuestStatus.tsx";
import { commitSubject } from "../parts/commitSubject.ts";

export interface CodeLineCardProps {
  commit: CodeLogEntry;
  at: DOMRect;
}

/**
 * Why a line is there, beside its stripe: the quest it was written for when
 * there is one, and the commit. On `document.body`, since the viewer clips
 * and may sit in a pane that moves.
 */
const CodeLineCard = (props: CodeLineCardProps) => {
  const { commit, at } = props;
  const [quest] = commit.quests;
  return createPortal(
    <div
      role="tooltip"
      data-testid="code-line-card"
      className="bg-popover text-popover-foreground pointer-events-none fixed z-50 w-80 max-w-[calc(100vw-1rem)] rounded-xl border p-3 shadow-lg"
      style={{
        left: Math.max(8, Math.min(at.right + 8, window.innerWidth - 336)),
        top: Math.max(8, Math.min(at.top - 8, window.innerHeight - 130)),
      }}
    >
      {quest && (
        <div className="mb-2 flex items-start gap-2 border-b pb-2">
          <CodeQuestStatus status={quest.status} className="mt-0.5" />
          <span className="min-w-0 text-sm leading-snug font-medium">
            {quest.title}
          </span>
          <span className="text-muted-foreground ms-auto text-xs">
            #Q{quest.number}
          </span>
        </div>
      )}
      <div className="mb-2 line-clamp-2 text-[13px] leading-snug">
        {commitSubject(commit.subject).text}
      </div>
      <div className="text-muted-foreground flex items-center gap-2 text-xs">
        <CodeAuthor commit={commit} className="size-4" />
        <span className="truncate">{codeAuthorName(commit)}</span>
        <span className="font-mono">{commit.sha.slice(0, 7)}</span>
        <TimeAgo
          value={commit.committedAt * 1000}
          className="ms-auto shrink-0"
        />
      </div>
    </div>,
    document.body,
  );
};

export default CodeLineCard;
