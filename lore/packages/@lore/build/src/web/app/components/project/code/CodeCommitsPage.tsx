import { Button, cn, Segmented } from "@alepha/ui";
import { currentProjectAtom, type I18n, LoreEmptyState } from "@lore/core/web";
import type { Infer } from "alepha";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link, useRouter } from "alepha/react/router";
import { Bot, Users } from "lucide-react";

import type { CodeCommitType } from "../../../../../api/schemas/codeCommitTypeSchema.ts";
import type { codeLogSchema } from "../../../../../api/schemas/codeLogSchema.ts";
import CodePathCrumbs from "./CodePathCrumbs.tsx";
import CodeRevisionMenu from "./CodeRevisionMenu.tsx";
import {
  type CodeCommitsQuery,
  codeCommitsHref,
} from "./commits/codeCommitsQuery.ts";
import CodeCommitTimeline from "./commits/CodeCommitTimeline.tsx";
import CodeTypeTag from "./parts/CodeTypeTag.tsx";
import { CODE_SCROLLER } from "./parts/whenNear.ts";

export interface CodeCommitsPageProps extends CodeCommitsQuery {
  log: Infer<typeof codeLogSchema>;
}

/**
 * A revision's history, `/commits/<revision>/<path>` (#Q4136): newest first,
 * by day, of one file or folder when a path is given, narrowed to people or
 * bots and to one kind of change in the URL. Read from the commit index,
 * which says so while it is still catching up.
 */
const CodeCommitsPage = (props: CodeCommitsPageProps) => {
  const { tr, l } = useI18n<I18n, "en">();
  const router = useRouter();
  const [project] = useStore(currentProjectAtom);
  if (!project) return null;
  const { log, by, type } = props;
  const { path } = log;
  const href = (query: CodeCommitsQuery) =>
    codeCommitsHref(project.slug, log.revision.name, path, query);
  // A kind with no commit left under the other filter stays, to be let go of.
  const types: { type: CodeCommitType; count: number }[] = [
    ...(log.types ?? []),
  ];
  if (type && !types.some((it) => it.type === type)) {
    types.push({ type, count: 0 });
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="code-commits">
      <div className="@container flex h-11 shrink-0 items-center gap-2 overflow-x-auto border-b px-3">
        <CodeRevisionMenu
          projectSlug={project.slug}
          revision={log.revision}
          kind="commits"
          path={path}
        />
        {path && (
          <div className="shrink-0">
            <CodePathCrumbs
              projectSlug={project.slug}
              revision={log.revision.name}
              path={path}
            />
          </div>
        )}
        <Segmented
          size="sm"
          tone="neutral"
          className="shrink-0"
          value={by ?? "all"}
          onChange={(value) =>
            void router.push(
              href({
                type,
                by: value === "people" || value === "bots" ? value : undefined,
              }),
            )
          }
          options={[
            { value: "all", label: tr("code.commits.everyone") },
            {
              value: "people",
              label: tr("code.commits.people"),
              icon: <Users className="size-3.5" />,
            },
            {
              value: "bots",
              label: tr("code.commits.bots"),
              icon: <Bot className="size-3.5" />,
            },
          ]}
        />
        <div className="ms-1 flex shrink-0 items-center gap-0.5">
          {types.map((it) => (
            <Button
              key={it.type}
              size="xs"
              variant="minimal"
              nativeButton={false}
              className={cn(type === it.type && "bg-hover font-medium")}
              render={
                <Link
                  href={href({
                    by,
                    type: type === it.type ? undefined : it.type,
                  })}
                  aria-current={type === it.type ? "true" : undefined}
                  data-testid={`code-type-${it.type}`}
                />
              }
            >
              <CodeTypeTag type={it.type} />
              <span className="text-muted-foreground tabular-nums">
                {l(it.count)}
              </span>
            </Button>
          ))}
        </div>
      </div>
      <div
        {...CODE_SCROLLER}
        role="region"
        aria-label={tr("code.tab.commits")}
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scroll region must take focus for the keyboard to scroll it (WCAG 2.1.1)
        tabIndex={0}
        className="focus-visible:ring-ring/50 min-h-0 flex-1 overflow-y-auto pb-16 outline-none focus-visible:ring-[3px] focus-visible:ring-inset"
      >
        {log.indexing ? (
          <p
            className="text-muted-foreground p-5 text-sm"
            data-testid="code-commits-indexing"
          >
            {tr("code.repo.indexing")}
          </p>
        ) : log.commits.length === 0 ? (
          <LoreEmptyState
            mood="seeking"
            look="around"
            title={tr("code.commits.none")}
          />
        ) : (
          // A history of its own: another one starts from its own first page.
          <CodeCommitTimeline
            key={[log.revision.sha, path, by, type].join(" ")}
            log={log}
            query={{ by, type }}
          />
        )}
      </div>
    </div>
  );
};

export default CodeCommitsPage;
