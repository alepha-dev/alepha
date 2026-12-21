import { cn } from "@alepha/ui";
import { useStore } from "alepha/react";
import { Link } from "alepha/react/router";
import { GitBranch } from "lucide-react";

import type { ProjectStatusBar } from "../../../../../api/schemas/projectStatusBarSchema.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";

export type LandingBranch = NonNullable<
  ProjectStatusBar["landing"]
>["branches"][number];

export interface LandingBranchListProps {
  branches: LandingBranch[];
  /**
   * A link was followed: the surface holding the list closes.
   */
  onNavigate?: () => void;
  className?: string;
  /**
   * Prefix of each entry's `data-testid`, followed by its branch.
   */
  testIdPrefix?: string;
}

/**
 * The Quest Flow branches waiting to land (#Q5777, #Q5815): `e/<n>`,
 * `q/<id>` or a run's `b/<job>`, each linked to its epic or its quest, or
 * to each of its quests when it holds several. Shown in the Jobs popover of
 * the project status bar (#Q5846).
 */
const LandingBranchList = (props: LandingBranchListProps) => {
  const [project] = useStore(currentProjectAtom);
  const projectSlug = project?.slug;
  const prefix = props.testIdPrefix ?? "landing-branch-";

  return (
    <ul
      className={cn(
        "divide-border/50 flex flex-col divide-y overflow-y-auto",
        props.className,
      )}
    >
      {props.branches.map((it) => {
        // One link per source: its epic, or its quest when it holds one; a
        // run's branch holding several quests links each.
        const single = it.epic
          ? { href: `epics/${it.epic.number}`, title: it.epic.title }
          : it.quests.length === 1
            ? {
                href: `quests/${it.quests[0].shortId}`,
                title: it.quests[0].title,
              }
            : undefined;
        const branchLabel = (
          <span className="text-muted-foreground inline-flex shrink-0 items-center gap-1 font-mono text-[11px]">
            <GitBranch className="size-2.5 shrink-0" aria-hidden />
            {it.branch}
          </span>
        );
        if (!single) {
          return (
            <li
              key={it.branch}
              data-testid={`${prefix}${it.branch}`}
              className="flex flex-col gap-1 py-1.5 text-xs font-medium"
            >
              {branchLabel}
              <ul className="flex flex-col gap-0.5 pl-3.5">
                {it.quests.map((quest) => (
                  <li key={quest.shortId} className="min-w-0 truncate">
                    {projectSlug ? (
                      <Link
                        href={`/${projectSlug}/quests/${quest.shortId}`}
                        onClick={props.onNavigate}
                        title={quest.title}
                        className="hover:text-primary transition-colors"
                      >
                        {quest.title}
                      </Link>
                    ) : (
                      quest.title
                    )}
                  </li>
                ))}
              </ul>
            </li>
          );
        }
        const body = (
          <>
            {branchLabel}
            <span className="min-w-0 truncate">{single.title}</span>
          </>
        );
        return (
          <li key={it.branch} data-testid={`${prefix}${it.branch}`}>
            {projectSlug ? (
              <Link
                href={`/${projectSlug}/${single.href}`}
                onClick={props.onNavigate}
                title={single.title}
                className="hover:text-primary flex min-w-0 items-center gap-2 py-1.5 text-xs font-medium transition-colors"
              >
                {body}
              </Link>
            ) : (
              <div className="flex min-w-0 items-center gap-2 py-1.5 text-xs font-medium">
                {body}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
};

export default LandingBranchList;
