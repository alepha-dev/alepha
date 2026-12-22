import { Button, CopyButton, TimeAgo } from "@alepha/ui";
import type { I18n } from "@lore/core/web";
import { useClient, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { Download, GitCompareArrows, Tag } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import type { CodeBrowserController } from "../../../../../../api/controllers/CodeBrowserController.ts";
import type { CodeTag } from "../../../../../../api/schemas/codeTagSchema.ts";
import { codeArchiveHref, codeCompareHref, codeHref } from "../codeHref.ts";
import { whenNear } from "../parts/whenNear.ts";
import CodeTagEntry from "./CodeTagEntry.tsx";

export interface CodeTagReleaseProps {
  projectId: number;
  projectSlug: string;
  tag: CodeTag;
  /**
   * The tag before it; absent on the first one, which brought everything.
   */
  previous?: string;
  live: ReactNode;
  last: boolean;
}

/**
 * A tag and what it brought since the one before it, read as it is reached.
 */
const CodeTagRelease = (props: CodeTagReleaseProps) => {
  const { tr, l } = useI18n<I18n, "en">();
  const api = useClient<CodeBrowserController>();
  const node = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const { tag, previous, projectSlug } = props;
  useEffect(() => {
    if (node.current && !near) {
      return whenNear(node.current, 400, () => setNear(true));
    }
  }, [near]);
  const { data } = useQuery(
    {
      enabled: near,
      key: ["code-tag-commits", props.projectId, previous, tag.sha],
      handler: async () => {
        const params = { projectId: props.projectId };
        if (!previous) {
          const { commits } = await api.getCodeLog({
            params,
            query: { at: tag.name, limit: 100 },
          });
          return { commits, count: undefined, more: false };
        }
        const { commits, ahead, aheadCapped } = await api.getCodeCompare({
          params,
          query: { base: previous, head: tag.name },
        });
        return { commits, count: ahead, more: aheadCapped };
      },
      onError: () => {},
    },
    [near, previous, tag.sha],
  );

  return (
    <div ref={node}>
      <CodeTagEntry
        projectSlug={projectSlug}
        last={props.last}
        title={tag.name}
        dot={
          <span className="flex size-6 items-center justify-center rounded-full bg-[var(--fi-amber)] text-[var(--fi-ink)]">
            <Tag className="size-3.5" />
          </span>
        }
        side={
          <>
            {tag.commit && <TimeAgo value={tag.commit.committedAt * 1000} />}
            <span className="flex items-center font-mono">
              <Link
                href={`/${projectSlug}/code/commit/${tag.sha}`}
                className="hover:underline"
              >
                {tag.sha.slice(0, 7)}
              </Link>
              <CopyButton
                value={tag.sha}
                size="icon-xs"
                variant="minimal"
                label={tr("code.commit.copySha")}
              />
            </span>
            {props.live}
          </>
        }
        stats={
          <>
            {data?.count !== undefined && (
              <span>
                {data.count === 1
                  ? tr("code.compare.ahead.one")
                  : tr("code.compare.ahead", {
                      args: [`${l(data.count)}${data.more ? "+" : ""}`],
                    })}
              </span>
            )}
            {tag.release && (
              <Link
                href={`/${projectSlug}/releases/${encodeURIComponent(tag.name)}`}
                data-testid="code-tag-notes"
                className="text-primary-text hover:underline"
              >
                {tr("code.tags.notes")}
              </Link>
            )}
          </>
        }
        actions={
          <>
            {previous && (
              <Button
                size="icon-sm"
                variant="outlined"
                nativeButton={false}
                render={
                  <Link
                    href={codeCompareHref(projectSlug, previous, tag.name)}
                    aria-label={tr("code.tags.compareWith", {
                      args: [previous],
                    })}
                    title={tr("code.tags.compareWith", { args: [previous] })}
                  />
                }
              >
                <GitCompareArrows />
              </Button>
            )}
            <Button
              size="sm"
              variant="outlined"
              nativeButton={false}
              render={<Link href={codeHref("tree", projectSlug, tag.name)} />}
            >
              {tr("code.tags.browse")}
            </Button>
            <Button
              size="icon-sm"
              variant="outlined"
              nativeButton={false}
              render={
                <a
                  href={codeArchiveHref(props.projectId, tag.name)}
                  download
                  aria-label={tr("code.archive")}
                  title={tr("code.archive")}
                />
              }
            >
              <Download />
            </Button>
          </>
        }
        commits={data?.commits}
        count={data?.count}
        allHref={
          previous
            ? codeCompareHref(projectSlug, previous, tag.name)
            : codeHref("commits", projectSlug, tag.name)
        }
      />
    </div>
  );
};

export default CodeTagRelease;
