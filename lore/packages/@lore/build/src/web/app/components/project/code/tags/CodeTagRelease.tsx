import { Button, CopyButton, TimeAgo } from "@alepha/ui";
import type { I18n } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { Download, GitCompareArrows, Tag } from "lucide-react";
import type { ReactNode } from "react";

import type { CodeTagCommits } from "../../../../../../api/schemas/codeTagCommitsSchema.ts";
import type { CodeTag } from "../../../../../../api/schemas/codeTagSchema.ts";
import { codeArchiveHref, codeCompareHref, codeHref } from "../codeHref.ts";
import CodeTagEntry from "./CodeTagEntry.tsx";

export interface CodeTagReleaseProps {
  projectId: number;
  projectSlug: string;
  tag: CodeTag;
  /**
   * The tag before it; absent on the first one, which brought everything.
   */
  previous?: string;
  /**
   * What it brought since that one; absent while it is read.
   */
  brought?: Pick<CodeTagCommits, "commits" | "count" | "countCapped">;
  live: ReactNode;
  last: boolean;
}

/**
 * A tag and what it brought since the one before it.
 */
const CodeTagRelease = (props: CodeTagReleaseProps) => {
  const { tr, l } = useI18n<I18n, "en">();
  const { tag, previous, brought, projectSlug } = props;

  return (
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
              tooltip
            />
          </span>
          {props.live}
        </>
      }
      stats={
        <>
          {brought?.count !== undefined && (
            <span>
              {brought.count === 1
                ? tr("code.compare.ahead.one")
                : tr("code.compare.ahead", {
                    args: [
                      `${l(brought.count)}${brought.countCapped ? "+" : ""}`,
                    ],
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
      commits={brought?.commits}
      count={brought?.count}
      allHref={
        previous
          ? codeCompareHref(projectSlug, previous, tag.name)
          : codeHref("commits", projectSlug, tag.name)
      }
    />
  );
};

export default CodeTagRelease;
