import {
  currentProjectAtom,
  type I18n,
  InspectorSection,
} from "@lore/core/web";
import type { Infer } from "alepha";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { ArrowRight } from "lucide-react";
import { useMemo } from "react";

import type { codeCompareSchema } from "../../../../../api/schemas/codeCompareSchema.ts";
import type { codeDiffSchema } from "../../../../../api/schemas/codeDiffSchema.ts";
import type { CodeDiffStat } from "../../../../../api/schemas/codeDiffStatSchema.ts";
import { codeCompareHref } from "./codeHref.ts";
import CodeRevisionMenu from "./CodeRevisionMenu.tsx";
import CodeChangeView from "./diff/CodeChangeView.tsx";
import CodeAuthor from "./parts/CodeAuthor.tsx";
import CodeQuestStatus from "./parts/CodeQuestStatus.tsx";
import { commitSubject } from "./parts/commitSubject.ts";

export interface CodeComparePageProps {
  compare: Infer<typeof codeCompareSchema>;
  diff?: Infer<typeof codeDiffSchema>;
  stat?: CodeDiffStat;
}

/**
 * `/compare/<base>...<head>` (#Q4137): what `head` has since its merge base
 * with `base`, its quests, its commits and its diff. Both sides are picked
 * here.
 */
const CodeComparePage = (props: CodeComparePageProps) => {
  const { tr, l } = useI18n<I18n, "en">();
  const [project] = useStore(currentProjectAtom);
  const { compare } = props;
  const quests = useMemo(
    () => [
      ...new Map(
        compare.commits.flatMap((it) =>
          it.quests.map((quest) => [quest.number, quest] as const),
        ),
      ).values(),
    ],
    [compare.commits],
  );
  if (!project) return null;
  const count = (value: number, capped: boolean) =>
    `${l(value)}${capped ? "+" : ""}`;
  const ahead = count(compare.ahead, compare.aheadCapped);

  return (
    <CodeChangeView
      data-testid="code-compare"
      projectId={project.id}
      projectSlug={project.slug}
      diff={props.diff}
      stat={props.stat}
      empty={
        compare.indexing
          ? tr("code.repo.indexing")
          : compare.mergeBase
            ? tr("code.compare.same")
            : compare.mergeBaseCapped
              ? tr("code.compare.capped")
              : tr("code.compare.unrelated")
      }
      detailsLabel={tr("code.compare.details")}
      details={
        <>
          {quests.length > 0 && (
            <InspectorSection
              title={tr("code.compare.quests", { args: [compare.base.name] })}
            >
              <ul className="-mx-2">
                {quests.map((quest) => (
                  <li key={quest.number}>
                    <Link
                      href={`/${project.slug}/quests/${quest.number}`}
                      className="hover:bg-hover-weak flex items-start gap-2 rounded-lg px-2 py-1.5 text-[13px] leading-[18px]"
                    >
                      <CodeQuestStatus
                        status={quest.status}
                        className="mt-0.5"
                      />
                      <span className="min-w-0 flex-1">{quest.title}</span>
                      <span className="text-muted-foreground text-[11px]">
                        #Q{quest.number}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </InspectorSection>
          )}
          {compare.commits.length > 0 && (
            <InspectorSection
              separator={quests.length > 0}
              title={tr("code.tab.commits")}
            >
              <ol className="-mx-2">
                {compare.commits.map((commit) => (
                  <li key={commit.sha}>
                    <Link
                      href={`/${project.slug}/code/commit/${commit.sha}`}
                      title={commit.subject}
                      className="hover:bg-hover-weak flex items-center gap-2 rounded-lg px-2 py-1.5 text-[13px]"
                    >
                      <CodeAuthor commit={commit} className="size-3.5" />
                      <span className="min-w-0 flex-1 truncate">
                        {commitSubject(commit.subject).text}
                      </span>
                      <span className="text-muted-foreground font-mono text-[11px]">
                        {commit.sha.slice(0, 7)}
                      </span>
                    </Link>
                  </li>
                ))}
              </ol>
            </InspectorSection>
          )}
        </>
      }
      header={
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <CodeRevisionMenu
            projectSlug={project.slug}
            revision={compare.base}
            hrefOf={(name) =>
              codeCompareHref(project.slug, name, compare.head.name)
            }
          />
          <ArrowRight
            aria-hidden
            className="text-muted-foreground size-4 shrink-0"
          />
          <CodeRevisionMenu
            projectSlug={project.slug}
            revision={compare.head}
            hrefOf={(name) =>
              codeCompareHref(project.slug, compare.base.name, name)
            }
          />
          {!compare.indexing && (
            <span
              className="text-muted-foreground ms-1 text-[13px] whitespace-nowrap"
              data-testid="code-compare-counts"
            >
              {compare.behind > 0
                ? tr("code.compare.counts", {
                    args: [ahead, count(compare.behind, compare.behindCapped)],
                  })
                : compare.ahead === 1
                  ? tr("code.compare.ahead.one")
                  : tr("code.compare.ahead", { args: [ahead] })}
            </span>
          )}
        </div>
      }
    />
  );
};

export default CodeComparePage;
