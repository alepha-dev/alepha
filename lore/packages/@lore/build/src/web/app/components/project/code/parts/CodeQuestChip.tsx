import { cn, HoverCard, HoverCardContent, HoverCardTrigger } from "@alepha/ui";
import type { Infer } from "alepha";
import { Link } from "alepha/react/router";
import { Grid3x2 } from "lucide-react";

import type { codeQuestRefSchema } from "../../../../../../api/schemas/codeQuestRefSchema.ts";
import CodeQuestStatus from "./CodeQuestStatus.tsx";

export interface CodeQuestChipProps {
  projectSlug: string;
  quest: Infer<typeof codeQuestRefSchema>;
  className?: string;
}

/**
 * A quest behind a commit: its number, a link to its page, its title and
 * status on hover. A plain path, since Build links Plan's page without
 * importing Plan.
 */
const CodeQuestChip = (props: CodeQuestChipProps) => {
  const { quest } = props;
  return (
    <HoverCard>
      <HoverCardTrigger
        render={
          <Link
            href={`/${props.projectSlug}/quests/${quest.number}`}
            aria-label={`#Q${quest.number} ${quest.title}`}
          />
        }
        className={cn(
          "text-muted-foreground hover:bg-hover-weak hover:text-foreground inline-flex h-5 shrink-0 items-center gap-1 rounded-md border px-1.5 text-[11px] font-medium tabular-nums",
          props.className,
        )}
      >
        <Grid3x2 aria-hidden className="size-3 text-[var(--fi-indigo)]" />
        #Q
        {quest.number}
      </HoverCardTrigger>
      <HoverCardContent className="w-80 p-3">
        <div className="flex items-start gap-2">
          <CodeQuestStatus status={quest.status} className="mt-0.5" />
          <span className="min-w-0 text-sm leading-snug font-medium">
            {quest.title}
          </span>
        </div>
      </HoverCardContent>
    </HoverCard>
  );
};

export default CodeQuestChip;
