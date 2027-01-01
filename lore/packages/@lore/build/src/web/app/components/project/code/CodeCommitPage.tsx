import {
  Button,
  CopyButton,
  TimeAgo,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@alepha/ui";
import { currentProjectAtom, type I18n } from "@lore/core/web";
import type { Infer } from "alepha";
import { useClient, useQuery, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import {
  ChevronLeft,
  ChevronRight,
  FolderTree,
  type LucideIcon,
} from "lucide-react";
import { Fragment } from "react";

import type { CodeBrowserController } from "../../../../../api/controllers/CodeBrowserController.ts";
import type { codeCommitDetailSchema } from "../../../../../api/schemas/codeCommitDetailSchema.ts";
import type { codeDiffSchema } from "../../../../../api/schemas/codeDiffSchema.ts";
import type { CodeDiffStat } from "../../../../../api/schemas/codeDiffStatSchema.ts";
import { codeHref } from "./codeHref.ts";
import CodeChangeView from "./diff/CodeChangeView.tsx";
import CodeCommitStory from "./diff/CodeCommitStory.tsx";
import CodeAuthor, { codeAuthorName } from "./parts/CodeAuthor.tsx";
import CodeQuestChip from "./parts/CodeQuestChip.tsx";
import CodeTypeTag from "./parts/CodeTypeTag.tsx";
import { commitSubject } from "./parts/commitSubject.ts";

export interface CodeCommitPageProps {
  commit: Infer<typeof codeCommitDetailSchema>;
  diff: Infer<typeof codeDiffSchema>;
  stat?: CodeDiffStat;
}

/**
 * One commit, `/commit/<sha>` (#Q4136): its message, its diff against its
 * first parent (from the empty tree for a root commit; a merge says which
 * parent it is diffed against), the commits beside it, and its story.
 */
const CodeCommitPage = (props: CodeCommitPageProps) => {
  const { tr } = useI18n<I18n, "en">();
  const api = useClient<CodeBrowserController>();
  const [project] = useStore(currentProjectAtom);
  const { commit } = props;
  const { data: context } = useQuery(
    {
      enabled: Boolean(project),
      key: ["code-commit-context", project?.id, commit.sha],
      handler: async () =>
        api.getCodeCommitContext({
          params: { projectId: project!.id, sha: commit.sha },
        }),
      onError: () => {},
    },
    [project?.id, commit.sha],
  );
  if (!project) return null;
  const hrefOf = (sha: string) =>
    `/${project.slug}/code/commit/${sha}` as const;
  const { type, scope, text } = commitSubject(commit.subject);
  const author = {
    authorName: commit.author.name,
    member: commit.member,
    bot: context?.bot,
  };

  const step = (
    icon: LucideIcon,
    label: string,
    href: `/${string}` | undefined,
    testId: string,
  ) => {
    const Icon = icon;
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              size="icon-sm"
              variant="minimal"
              className="text-muted-foreground"
              data-testid={testId}
              {...(href
                ? {
                    nativeButton: false,
                    render: <Link href={href} aria-label={label} />,
                  }
                : { disabled: true, "aria-label": label })}
            />
          }
        >
          <Icon />
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
    );
  };

  const merge = commit.parents.length > 1;
  return (
    <CodeChangeView
      data-testid="code-commit"
      projectId={project.id}
      projectSlug={project.slug}
      diff={props.diff}
      stat={props.stat}
      empty={tr("code.diff.noChange")}
      detailsLabel={tr("code.commit.details")}
      details={
        <CodeCommitStory
          projectSlug={project.slug}
          commit={commit}
          context={context}
        />
      }
      header={
        <>
          <h1
            className="text-[15px] leading-snug font-semibold text-balance wrap-anywhere"
            title={commit.subject}
          >
            {text}
          </h1>
          <div className="text-muted-foreground mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            <CodeTypeTag type={type} className="text-foreground" />
            {scope && <span>{scope}</span>}
            {commit.quests.map((quest) => (
              <CodeQuestChip
                key={quest.number}
                projectSlug={project.slug}
                quest={quest}
              />
            ))}
            <span className="flex items-center gap-1.5">
              <CodeAuthor commit={author} className="size-4" />
              {codeAuthorName(author)}
            </span>
            {(commit.committer.email !== commit.author.email ||
              commit.committer.name !== commit.author.name) && (
              <span>
                {tr("code.commit.committed", { args: [commit.committer.name] })}
              </span>
            )}
            <TimeAgo
              value={commit.committer.at * 1000}
              className="tabular-nums"
            />
            <span
              className="flex items-center font-mono"
              data-testid="code-commit-sha"
              title={commit.sha}
            >
              {commit.sha.slice(0, 7)}
              <CopyButton
                value={commit.sha}
                size="icon-xs"
                variant="minimal"
                label={tr("code.commit.copySha")}
                tooltip
              />
            </span>
          </div>
        </>
      }
      actions={
        <>
          {step(
            FolderTree,
            tr("code.commit.browse"),
            codeHref("tree", project.slug, commit.sha),
            "code-commit-browse",
          )}
          {step(
            ChevronLeft,
            tr("code.commit.newer"),
            context?.newer && hrefOf(context.newer.sha),
            "code-commit-newer",
          )}
          {step(
            ChevronRight,
            tr("code.commit.older"),
            context?.older && hrefOf(context.older.sha),
            "code-commit-older",
          )}
        </>
      }
      intro={
        (commit.body.trim() || merge) && (
          <div className="flex flex-col gap-3 border-b px-4 py-3 text-[13px]">
            {commit.body.trim() && (
              <p
                className="max-w-[80ch] wrap-anywhere whitespace-pre-wrap"
                data-testid="code-commit-body"
              >
                {commit.body.trim()}
              </p>
            )}
            {merge && (
              <p
                className="text-muted-foreground text-xs"
                data-testid="code-commit-parents"
              >
                {tr("code.commit.parents")}{" "}
                {commit.parents.map((parent) => (
                  <Fragment key={parent}>
                    <Link
                      href={hrefOf(parent)}
                      className="font-mono hover:underline"
                    >
                      {parent.slice(0, 7)}
                    </Link>{" "}
                  </Fragment>
                ))}
                {tr("code.commit.mergeDiff", {
                  args: [commit.parents[0]!.slice(0, 7)],
                })}
              </p>
            )}
          </div>
        )
      }
    />
  );
};

export default CodeCommitPage;
