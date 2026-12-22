import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  TimeAgo,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@alepha/ui";
import type { I18n } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { Bot, Ellipsis, GitCompareArrows, Trash2 } from "lucide-react";

import type { CodeBranch } from "../../../../../../api/schemas/codeBranchSchema.ts";
import { codeCompareHref, codeHref } from "../codeHref.ts";
import CodeQuestStatus from "../parts/CodeQuestStatus.tsx";
import CodeBranchDiverge from "./CodeBranchDiverge.tsx";
import { codeBranchRefs, codeBranchTitle } from "./codeBranchGroups.ts";

export interface CodeBranchRowProps {
  projectSlug: string;
  defaultBranch: string;
  branch: CodeBranch;
  /**
   * Left out for a reader who may not delete it.
   */
  onDelete?: () => void;
}

/**
 * A branch: what works on it and how far it is, what it is about, and how it
 * stands beside the default branch.
 */
const CodeBranchRow = (props: CodeBranchRowProps) => {
  const { tr } = useI18n<I18n, "en">();
  const { branch, projectSlug } = props;
  const { owner, job } = branch;
  const refs = codeBranchRefs(branch);
  const verify = branch.verify?.state;

  return (
    <li
      className="hover:bg-hover-weak flex min-h-12 items-center gap-3 px-5 py-1.5 max-sm:px-3"
      data-testid="code-branch-row"
    >
      <div className="min-w-0 flex-1 ps-6 max-sm:ps-0">
        <div className="flex min-w-0 items-center gap-2 text-xs">
          <Link
            href={codeHref("tree", projectSlug, branch.name)}
            className="min-w-0 truncate font-mono text-[12.5px] font-medium hover:underline"
          >
            {branch.name}
          </Link>
          {job && (
            <Link
              href={`/${projectSlug}/jobs/${job.jobId}`}
              data-testid="code-branch-job"
              title={job.bot?.name}
              className="inline-flex shrink-0 items-center gap-1 text-[var(--fi-violet)] hover:underline"
            >
              <Bot aria-hidden className="size-3.5" />
              {tr(`code.branches.job.${job.status}`)}
            </Link>
          )}
          {owner?.progress ? (
            <span className="text-muted-foreground shrink-0">
              {tr("code.branches.progress", {
                args: [
                  String(owner.progress.done),
                  String(owner.progress.total),
                ],
              })}
            </span>
          ) : (
            owner?.kind === "quest" && <CodeQuestStatus status={owner.status} />
          )}
          {verify && (
            <a
              href={branch.verify?.targetUrl}
              className={cn(
                "shrink-0",
                verify === "passing"
                  ? "text-success-text"
                  : verify === "failing"
                    ? "text-danger-text"
                    : "text-[var(--fi-amber)]",
                branch.verify?.targetUrl && "hover:underline",
              )}
            >
              {tr(`code.verify.${verify}`)}
            </a>
          )}
          {branch.landed && (
            <span className="text-muted-foreground shrink-0">
              {tr("code.branches.landed")}
            </span>
          )}
        </div>
        <div className="text-muted-foreground truncate text-[13px]">
          {refs.length > 0 && (
            <span className="tabular-nums">{refs.join(", ")} </span>
          )}
          {codeBranchTitle(branch)}
        </div>
      </div>
      {branch.isDefault ? (
        <span className="w-[200px] shrink-0 max-lg:hidden" />
      ) : (
        <CodeBranchDiverge branch={branch} />
      )}
      <span className="text-muted-foreground w-[84px] shrink-0 text-end text-xs tabular-nums max-md:hidden">
        {branch.commit && <TimeAgo value={branch.commit.committedAt * 1000} />}
      </span>
      <span className="flex w-16 shrink-0 justify-end">
        {!branch.isDefault && (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="minimal"
                  className="text-muted-foreground"
                  nativeButton={false}
                  render={
                    <Link
                      href={codeCompareHref(
                        projectSlug,
                        props.defaultBranch,
                        branch.name,
                      )}
                      aria-label={tr("code.branches.compare")}
                    />
                  }
                />
              }
            >
              <GitCompareArrows />
            </TooltipTrigger>
            <TooltipContent>{tr("code.branches.compare")}</TooltipContent>
          </Tooltip>
        )}
        {props.onDelete && (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="minimal"
                  aria-label={tr("code.branches.more", { args: [branch.name] })}
                  className="text-muted-foreground"
                />
              }
            >
              <Ellipsis />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={props.onDelete}>
                <Trash2 />
                {tr("code.branches.delete.label", { args: [branch.name] })}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </span>
    </li>
  );
};

export default CodeBranchRow;
