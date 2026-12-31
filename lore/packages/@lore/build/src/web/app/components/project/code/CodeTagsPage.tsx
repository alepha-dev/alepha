import { currentProjectAtom, type I18n, LoreEmptyState } from "@lore/core/web";
import { useClient, useQuery, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Rocket } from "lucide-react";
import { useMemo } from "react";

import type { CodeBrowserController } from "../../../../../api/controllers/CodeBrowserController.ts";
import { currentCodeRepoAtom } from "../../../atoms/currentCodeRepoAtom.ts";
import CodeRefTag from "./parts/CodeRefTag.tsx";
import { CODE_SCROLLER } from "./parts/whenNear.ts";
import CodeTagGroup from "./tags/CodeTagGroup.tsx";
import CodeTagsLoading from "./tags/CodeTagsLoading.tsx";
import CodeUnreleased from "./tags/CodeUnreleased.tsx";
import { useCodeUnreleased } from "./tags/useCodeUnreleased.ts";

/**
 * Every tag, the latest first, an annotated one read at its commit (#Q4137),
 * with what it brought since the one before, and over them what no tag has
 * yet (#Q6152).
 *
 * The list is drawn once its first screen is known: the tags, what the first
 * ones brought, and whether something is not released. Each of them drawn as
 * it answers pushed the others down (#Q6707). The groups under it are read as
 * they are reached, off the screen.
 */
const CodeTagsPage = () => {
  const { tr } = useI18n<I18n, "en">();
  const api = useClient<CodeBrowserController>();
  const [project] = useStore(currentProjectAtom);
  const [detail] = useStore(currentCodeRepoAtom);
  const params = { projectId: project?.id ?? 0 };
  const { data, error } = useQuery(
    {
      enabled: Boolean(project && detail),
      key: ["code-tags", project?.id],
      handler: async () => api.listCodeTags({ params }),
    },
    [project?.id],
  );
  const { data: live } = useQuery(
    {
      enabled: Boolean(project && detail),
      key: ["code-deployments", project?.id],
      handler: async () => api.listCodeDeployments({ params }),
      onError: () => {},
    },
    [project?.id],
  );
  const { data: first, loading: firstLoading } = useQuery(
    {
      enabled: Boolean(project && detail),
      key: ["code-tag-commits", project?.id, "first"],
      handler: async () =>
        (await api.listCodeTagCommits({ params, query: { limit: GROUP } }))
          .tags,
      onError: () => {},
    },
    [project?.id],
  );
  const { data: unreleased, loading: unreleasedLoading } = useCodeUnreleased(
    project?.id,
    detail,
  );
  const tags = useMemo(
    () =>
      data?.tags.toSorted(
        (a, b) => (b.commit?.committedAt ?? 0) - (a.commit?.committedAt ?? 0),
      ),
    [data],
  );
  const groups = useMemo(
    () =>
      Array.from({ length: Math.ceil((tags?.length ?? 0) / GROUP) }, (_, it) =>
        tags!.slice(it * GROUP, (it + 1) * GROUP),
      ),
    [tags],
  );
  // Read apart from the list: with a tag pushed in between, one answer may
  // know it and the other not. The group then reads its own.
  const firstCovers = groups[0]?.every((tag) =>
    first?.some((it) => it.tag === tag.name),
  );
  if (!project || !detail) return null;
  const known = (first || !firstLoading) && (unreleased || !unreleasedLoading);
  const liveOf = (shas: string[]) =>
    live?.deployments
      .filter((it) => shas.includes(it.commitSha))
      .map((it) => (
        <CodeRefTag
          key={`${it.app} ${it.env}`}
          tone="success"
          title={`${it.app} ${it.env}`}
          icon={<Rocket className="size-3" />}
        >
          <span className="capitalize">{it.env}</span>
        </CodeRefTag>
      ));

  return (
    <div
      {...CODE_SCROLLER}
      role="region"
      aria-label={tr("code.tab.tags")}
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scroll region must take focus for the keyboard to scroll it (WCAG 2.1.1)
      tabIndex={0}
      className="focus-visible:ring-ring/50 min-h-0 flex-1 overflow-y-auto outline-none focus-visible:ring-[3px] focus-visible:ring-inset"
      data-testid="code-tags"
    >
      {tags?.length === 0 && (
        <LoreEmptyState mood="calm" title={tr("code.tags.none")} />
      )}
      {!error && !(tags && (known || tags.length === 0)) && (
        <div className="mx-auto max-w-5xl px-6 pt-6 pb-20 max-sm:px-4">
          <CodeTagsLoading />
        </div>
      )}
      {tags && tags.length > 0 && known && (
        <div className="mx-auto max-w-5xl px-6 pt-6 pb-20 max-sm:px-4">
          <CodeUnreleased
            data={unreleased}
            projectSlug={project.slug}
            branch={detail.repository.defaultBranch}
            liveOf={liveOf}
          />
          {groups.map((group, index) => (
            <CodeTagGroup
              key={group[0]!.name}
              projectId={project.id}
              projectSlug={project.slug}
              tags={group}
              before={groups[index + 1]?.[0]?.name}
              brought={index === 0 && firstCovers ? first : undefined}
              liveOf={liveOf}
            />
          ))}
        </div>
      )}
    </div>
  );
};

export default CodeTagsPage;

/**
 * Tags read at once: more than a tall window shows when each brought a few
 * commits.
 */
const GROUP = 5;
