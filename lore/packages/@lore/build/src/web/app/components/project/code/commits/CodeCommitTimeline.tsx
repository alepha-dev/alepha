import { Skeleton } from "@alepha/ui";
import { currentProjectAtom, type I18n } from "@lore/core/web";
import type { Infer } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import {
  useClient,
  useInfiniteQuery,
  useInject,
  useQuery,
  useStore,
} from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Fragment, useEffect, useMemo, useRef } from "react";

import type { CodeBrowserController } from "../../../../../../api/controllers/CodeBrowserController.ts";
import type { CodeDeployment } from "../../../../../../api/schemas/codeDeploymentSchema.ts";
import type { codeLogSchema } from "../../../../../../api/schemas/codeLogSchema.ts";
import { currentCodeRepoAtom } from "../../../../atoms/currentCodeRepoAtom.ts";
import { useHydrated } from "../parts/useHydrated.ts";
import CodeCommitRow from "./CodeCommitRow.tsx";
import {
  CODE_COMMITS_PAGE,
  type CodeCommitsQuery,
} from "./codeCommitsQuery.ts";
import CodeCommitTagRow from "./CodeCommitTagRow.tsx";
import { codeTimeline } from "./codeTimeline.ts";
import { useCommitStats } from "./useCommitStats.ts";

type CodeLog = Infer<typeof codeLogSchema>;

export interface CodeCommitTimelineProps {
  /**
   * The history's first page, as the route read it.
   */
  log: CodeLog;
  query: CodeCommitsQuery;
}

/**
 * A history by day, more of it read as the reader nears its end. The tags it
 * passes and the commits that are deployed are marked on it.
 */
const CodeCommitTimeline = (props: CodeCommitTimelineProps) => {
  const { tr, l } = useI18n<I18n, "en">();
  const api = useClient<CodeBrowserController>();
  const dt = useInject(DateTimeProvider);
  const hydrated = useHydrated();
  const [project] = useStore(currentProjectAtom);
  const [detail] = useStore(currentCodeRepoAtom);
  const { log, query } = props;
  const projectId = project?.id;
  const { sha } = log.revision;

  const list = useInfiniteQuery<CodeLog, number>(
    {
      enabled: projectId !== undefined,
      key: ["code-log", projectId, sha, log.path, query.by, query.type],
      initialData: { pages: [log], pageParams: [0] },
      initialPageParam: 0,
      staleTime: [5, "minutes"],
      getNextPageParam: (last) => (last.more ? last.page + 1 : undefined),
      handler: async (_ctx, page) =>
        api.getCodeLog({
          params: { projectId: projectId! },
          query: {
            ref: sha,
            path: log.path || undefined,
            limit: CODE_COMMITS_PAGE,
            page,
            ...query,
          },
        }),
    },
    [projectId, sha, log.path, query.by, query.type],
  );
  const commits = useMemo(
    () => list.pages.flatMap((page) => page.commits),
    [list.pages],
  );
  const stats = useCommitStats(
    projectId,
    useMemo(() => commits.map((it) => it.sha), [commits]),
  );
  const { data: deployed } = useQuery(
    {
      enabled: projectId !== undefined,
      key: ["code-deployments", projectId],
      handler: async () =>
        api.listCodeDeployments({ params: { projectId: projectId! } }),
      onError: () => {},
    },
    [projectId],
  );
  // The whole history, whose rows are each other's neighbours.
  const whole = !log.path && !query.by && !query.type;
  const { data: since } = useQuery(
    {
      enabled: projectId !== undefined && whole,
      key: ["code-since-tag", projectId, sha],
      handler: async () =>
        api.getCodeSinceTag({
          params: { projectId: projectId! },
          query: { ref: sha },
        }),
      onError: () => {},
    },
    [projectId, sha, whole],
  );

  const live = useMemo(() => {
    const by = new Map<string, CodeDeployment[]>();
    for (const it of deployed?.deployments ?? []) {
      by.set(it.commitSha, [...(by.get(it.commitSha) ?? []), it]);
    }
    return by;
  }, [deployed]);
  const tags = useMemo(() => {
    const by = new Map<string, string[]>();
    for (const it of detail?.tags ?? []) {
      by.set(it.sha, [...(by.get(it.sha) ?? []), it.name]);
    }
    return by;
  }, [detail]);

  // The reader's days once in their browser, UTC's until then.
  const at = (seconds: number) =>
    hydrated ? dt.of(seconds * 1000) : dt.of(seconds * 1000).tz("UTC");
  const days = codeTimeline(
    commits,
    (seconds) => at(seconds).format("YYYY-MM-DD"),
    whole,
  );
  const now = dt.now();
  const today = now.format("YYYY-MM-DD");
  const yesterday = now.subtract(1, "day").format("YYYY-MM-DD");
  const dayName = (day: string, seconds: number) =>
    hydrated && day === today
      ? tr("code.commits.today")
      : hydrated && day === yesterday
        ? tr("code.commits.yesterday")
        : l(new Date(seconds * 1000), {
            date: {
              weekday: "long",
              day: "numeric",
              month: "long",
              year:
                day.slice(0, 4) === today.slice(0, 4) ? undefined : "numeric",
              ...(hydrated ? {} : { timeZone: "UTC" }),
            },
          });

  // The end of the list, watched: near it with more to read, the next page
  // loads. Asked once per length, so a failed read is not retried in a loop.
  const end = useRef<HTMLDivElement>(null);
  const askedAt = useRef(-1);
  const { hasMore } = list;
  useEffect(() => {
    const node = end.current;
    if (!node || !hasMore) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((it) => it.isIntersecting)) return;
        if (list.loadingMore || askedAt.current === commits.length) return;
        askedAt.current = commits.length;
        void list.loadMore();
      },
      { rootMargin: "600px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMore, list, commits.length]);

  if (!project) return null;
  return (
    <>
      {days.map(({ day, rows }, position) => (
        <section key={day} data-testid="code-commits-day">
          <h2 className="bg-background sticky top-0 z-[3] flex h-9 items-end gap-2 px-5 pb-1.5 text-[13px] font-medium">
            {dayName(day, rows[0]!.commit.committedAt)}
            {/* The last day may have more of it to read. */}
            {!(hasMore && position === days.length - 1) && (
              <span className="text-muted-foreground font-normal tabular-nums">
                {rows.length}
              </span>
            )}
          </h2>
          <ol>
            {rows.map((row, index) => (
              <Fragment key={row.commit.sha}>
                {whole &&
                  tags.get(row.commit.sha)?.map((name) => (
                    <CodeCommitTagRow
                      key={name}
                      projectSlug={project.slug}
                      name={name}
                      since={
                        since?.tag?.name === name
                          ? {
                              commits: since.commits,
                              revision: log.revision.name,
                            }
                          : undefined
                      }
                    />
                  ))}
                <CodeCommitRow
                  projectSlug={project.slug}
                  row={row}
                  last={index === rows.length - 1}
                  time={at(row.commit.committedAt).format("HH:mm")}
                  stat={stats.get(row.commit.sha)}
                  live={live.get(row.commit.sha)}
                />
              </Fragment>
            ))}
          </ol>
        </section>
      ))}
      {hasMore && (
        <div
          ref={end}
          className="flex flex-col gap-4 px-5 py-3"
          data-testid="code-commits-more"
        >
          {[62, 48, 71].map((it) => (
            <Skeleton key={it} className="h-4" style={{ width: `${it}%` }} />
          ))}
        </div>
      )}
    </>
  );
};

export default CodeCommitTimeline;
