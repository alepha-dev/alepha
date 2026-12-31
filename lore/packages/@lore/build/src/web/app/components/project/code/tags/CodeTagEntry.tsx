import { Button } from "@alepha/ui";
import type { I18n } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { type ReactNode, useMemo } from "react";

import type { CodeLogEntry } from "../../../../../../api/schemas/codeLogEntrySchema.ts";
import CodeAuthor from "../parts/CodeAuthor.tsx";
import CodeQuestChip from "../parts/CodeQuestChip.tsx";
import CodeTypeTag from "../parts/CodeTypeTag.tsx";
import { commitSubject } from "../parts/commitSubject.ts";
import CodeTagLinesLoading from "./CodeTagLinesLoading.tsx";

export interface CodeTagEntryProps {
  projectSlug: string;
  title: ReactNode;
  dot: ReactNode;
  /**
   * Under the title: when, which commit, where it runs.
   */
  side: ReactNode;
  stats?: ReactNode;
  actions: ReactNode;
  /**
   * What it brought; absent while it is read, and lines hold its place.
   */
  commits?: CodeLogEntry[];
  /**
   * How many it brought, when `commits` may hold only the last ones.
   */
  count?: number;
  /**
   * Where all of them are.
   */
  allHref: `/${string}`;
  last: boolean;
}

/**
 * A version on the Tags page, or what has none yet: its name on the left of
 * the line of time, and what it brought on the right, one line for a quest
 * however many commits it took.
 */
const CodeTagEntry = (props: CodeTagEntryProps) => {
  const { tr } = useI18n<I18n, "en">();
  const { commits } = props;
  const lines = useMemo(() => {
    const seen = new Set<number>();
    return (commits ?? []).filter((it) => {
      const quest = it.quests[0];
      if (!quest) return true;
      if (seen.has(quest.number)) return false;
      seen.add(quest.number);
      return true;
    });
  }, [commits]);
  const more =
    lines.length > LINES || (props.count ?? 0) > (commits?.length ?? 0);

  return (
    <section
      className="grid grid-cols-[170px_24px_minmax(0,1fr)] gap-x-4 max-md:grid-cols-[24px_minmax(0,1fr)]"
      data-testid="code-tag"
    >
      <div className="flex min-w-0 flex-col items-end gap-1.5 pt-0.5 text-xs max-md:hidden">
        <h2 className="max-w-full truncate text-xl leading-6 font-semibold tabular-nums">
          {props.title}
        </h2>
        <div className="text-muted-foreground flex flex-col items-end gap-1.5">
          {props.side}
        </div>
      </div>
      <div aria-hidden className="relative flex justify-center">
        {!props.last && (
          <span className="bg-border absolute top-7 bottom-0 w-px" />
        )}
        <span className="relative flex h-7 items-center">{props.dot}</span>
      </div>
      <div className="min-w-0 pb-10">
        <div className="mb-2 flex min-h-7 flex-wrap items-center gap-2">
          <span
            aria-hidden
            className="truncate text-lg font-semibold tabular-nums md:hidden"
          >
            {props.title}
          </span>
          <span className="text-muted-foreground flex items-center gap-3 text-[13px] tabular-nums">
            {props.stats}
          </span>
          <div className="ms-auto flex gap-1.5">{props.actions}</div>
        </div>
        {!commits && <CodeTagLinesLoading />}
        {lines.length > 0 && (
          <ul className="border-t">
            {lines.slice(0, LINES).map((commit) => {
              const { type, text } = commitSubject(commit.subject);
              const quest = commit.quests[0];
              return (
                <li
                  key={commit.sha}
                  className="hover:bg-hover-weak relative flex h-9 items-center gap-3 border-b px-2 text-[13px]"
                  data-testid="code-tag-line"
                >
                  <span className="w-[68px] shrink-0 max-sm:hidden">
                    <CodeTypeTag type={type} />
                  </span>
                  <Link
                    href={`/${props.projectSlug}/code/commit/${commit.sha}`}
                    title={commit.subject}
                    className="min-w-0 flex-1 truncate outline-none focus-visible:underline"
                  >
                    <span aria-hidden className="absolute inset-0" />
                    {quest?.title ?? text}
                  </Link>
                  {quest && (
                    <span className="relative flex">
                      <CodeQuestChip
                        projectSlug={props.projectSlug}
                        quest={quest}
                      />
                    </span>
                  )}
                  <CodeAuthor commit={commit} />
                </li>
              );
            })}
          </ul>
        )}
        {more && (
          <Button
            size="sm"
            variant="minimal"
            className="text-muted-foreground mt-1.5"
            nativeButton={false}
            render={<Link href={props.allHref} />}
          >
            {tr("code.tags.all")}
          </Button>
        )}
      </div>
    </section>
  );
};

export default CodeTagEntry;

const LINES = 10;
