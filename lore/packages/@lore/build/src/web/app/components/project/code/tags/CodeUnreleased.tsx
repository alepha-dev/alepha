import { Button } from "@alepha/ui";
import type { I18n } from "@lore/core/web";
import { useClient, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { GitCompareArrows } from "lucide-react";
import type { ReactNode } from "react";

import type { CodeBrowserController } from "../../../../../../api/controllers/CodeBrowserController.ts";
import { codeCompareHref } from "../codeHref.ts";
import CodeDelta from "../parts/CodeDelta.tsx";
import CodeTagEntry from "./CodeTagEntry.tsx";

export interface CodeUnreleasedProps {
  projectId: number;
  projectSlug: string;
  branch: string;
  /**
   * The copies that run one of these commits.
   */
  liveOf: (shas: string[]) => ReactNode;
}

/**
 * What the default branch has since its newest tag; nothing when that tag is
 * its last commit.
 */
const CodeUnreleased = (props: CodeUnreleasedProps) => {
  const { tr, l } = useI18n<I18n, "en">();
  const api = useClient<CodeBrowserController>();
  const { projectId, projectSlug, branch } = props;
  const params = { projectId };
  const { data } = useQuery(
    {
      key: ["code-unreleased", projectId],
      handler: async () => {
        const since = await api.getCodeSinceTag({ params, query: {} });
        const compare =
          since.tag && since.commits > 0
            ? await api.getCodeCompare({
                params,
                query: { base: since.tag.name, head: branch },
              })
            : undefined;
        return { ...since, compare };
      },
      onError: () => {},
    },
    [projectId, branch],
  );
  if (!data?.tag || !data.compare) return null;
  const files = data.diff?.files.length ?? 0;
  const href = codeCompareHref(projectSlug, data.tag.name, branch);
  return (
    <CodeTagEntry
      projectSlug={projectSlug}
      last={false}
      title={tr("code.tags.unreleased")}
      dot={
        <span className="border-primary bg-background size-4 rounded-full border-2 border-dashed" />
      }
      side={
        <>
          <span>{tr("code.tags.on", { args: [branch] })}</span>
          {props.liveOf(data.compare.commits.map((it) => it.sha))}
        </>
      }
      stats={
        <>
          <span>
            {data.commits === 1
              ? tr("code.compare.ahead.one")
              : tr("code.compare.ahead", { args: [l(data.commits)] })}
          </span>
          {data.diff && (
            <>
              <span>
                {files === 1
                  ? tr("code.commits.files.one")
                  : tr("code.commits.files", {
                      args: [`${l(files)}${data.diff.partial ? "+" : ""}`],
                    })}
              </span>
              <CodeDelta
                additions={data.diff.additions}
                deletions={data.diff.deletions}
              />
            </>
          )}
        </>
      }
      actions={
        <Button
          size="sm"
          variant="outlined"
          nativeButton={false}
          render={<Link href={href} />}
        >
          <GitCompareArrows />
          {tr("code.tags.compare")}
        </Button>
      }
      commits={data.compare.commits}
      count={data.commits}
      allHref={href}
    />
  );
};

export default CodeUnreleased;
