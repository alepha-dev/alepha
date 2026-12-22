import { currentProjectAtom, type I18n, LoreEmptyState } from "@lore/core/web";
import { useClient, useQuery, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Rocket } from "lucide-react";
import { useMemo } from "react";

import type { CodeBrowserController } from "../../../../../api/controllers/CodeBrowserController.ts";
import { currentCodeRepoAtom } from "../../../atoms/currentCodeRepoAtom.ts";
import CodeRefTag from "./parts/CodeRefTag.tsx";
import { CODE_SCROLLER } from "./parts/whenNear.ts";
import CodeTagRelease from "./tags/CodeTagRelease.tsx";
import CodeUnreleased from "./tags/CodeUnreleased.tsx";

/**
 * Every tag, the latest first, an annotated one read at its commit (#Q4137),
 * with what it brought since the one before, and over them what no tag has
 * yet (#Q6152).
 */
const CodeTagsPage = () => {
  const { tr } = useI18n<I18n, "en">();
  const api = useClient<CodeBrowserController>();
  const [project] = useStore(currentProjectAtom);
  const [detail] = useStore(currentCodeRepoAtom);
  const params = { projectId: project?.id ?? 0 };
  const { data } = useQuery(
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
  const tags = useMemo(
    () =>
      data?.tags.toSorted(
        (a, b) => (b.commit?.committedAt ?? 0) - (a.commit?.committedAt ?? 0),
      ),
    [data],
  );
  if (!project || !detail) return null;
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
      {tags && tags.length > 0 && (
        <div className="mx-auto max-w-5xl px-6 pt-6 pb-20 max-sm:px-4">
          <CodeUnreleased
            projectId={project.id}
            projectSlug={project.slug}
            branch={detail.repository.defaultBranch}
            liveOf={liveOf}
          />
          {tags.map((tag, index) => (
            <CodeTagRelease
              key={tag.name}
              projectId={project.id}
              projectSlug={project.slug}
              tag={tag}
              previous={tags[index + 1]?.name}
              live={liveOf([tag.sha])}
              last={index === tags.length - 1}
            />
          ))}
        </div>
      )}
    </div>
  );
};

export default CodeTagsPage;
