import {
  cn,
  CopyButton,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@alepha/ui";
import type { I18n } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { Rocket } from "lucide-react";

import type { CodeCommitStat } from "../../../../../../api/schemas/codeCommitStatSchema.ts";
import type { CodeDeployment } from "../../../../../../api/schemas/codeDeploymentSchema.ts";
import CodeAuthor from "../parts/CodeAuthor.tsx";
import CodeDelta from "../parts/CodeDelta.tsx";
import CodeQuestChip from "../parts/CodeQuestChip.tsx";
import CodeRefTag from "../parts/CodeRefTag.tsx";
import CodeTypeTag from "../parts/CodeTypeTag.tsx";
import CodeVerifyIcon from "../parts/CodeVerifyIcon.tsx";
import { commitSubject } from "../parts/commitSubject.ts";
import type { CodeTimelineRow } from "./codeTimeline.ts";

export interface CodeCommitRowProps {
  projectSlug: string;
  row: CodeTimelineRow;
  last: boolean;
  time: string;
  stat?: CodeCommitStat;
  /**
   * The copies that run this very commit.
   */
  live?: CodeDeployment[];
}

/**
 * A commit on the timeline: what Verify said, what changed and for which
 * quest, how much, who and when. The commits of one landing share a rail.
 */
const CodeCommitRow = (props: CodeCommitRowProps) => {
  const { tr } = useI18n<I18n, "en">();
  const { commit, verified, joinedUp, joinedDown } = props.row;
  const { type, scope, text } = commitSubject(commit.subject);
  const joined = joinedUp || joinedDown;
  const state = verified?.verify?.state;
  const said = state ? tr(`code.verify.${state}`) : tr("code.verify.none");
  const status = joined ? `${said}, ${tr("code.commits.together")}` : said;
  const { stat } = props;

  return (
    <li
      className="group hover:bg-hover-weak relative flex min-h-9 items-center gap-3 ps-[13px] pe-5 text-[13px] max-md:py-1.5 max-md:pe-3"
      data-testid="code-commit-row"
      data-joined={joined ? "" : undefined}
    >
      <span
        aria-hidden
        className={cn(
          "bg-border absolute start-[25px] top-0 w-px",
          props.last ? "h-1/2" : "h-full",
        )}
      />
      {joined && (
        <span
          aria-hidden
          className={cn(
            "bg-background absolute start-[13px] w-[26px] border",
            state === "failing" ? "border-danger/60" : "border-success/60",
            joinedUp && joinedDown
              ? "inset-y-0 border-y-0"
              : joinedDown
                ? "top-1 bottom-0 rounded-t-full border-b-0"
                : "top-0 bottom-1 rounded-b-full border-t-0",
          )}
        />
      )}
      <Tooltip>
        <TooltipTrigger
          render={
            <span
              role="img"
              aria-label={status}
              className={cn(
                "relative z-[1] flex size-[26px] shrink-0 items-center justify-center rounded-full",
                !joined && "bg-background",
              )}
            />
          }
        >
          <CodeVerifyIcon state={state} />
        </TooltipTrigger>
        <TooltipContent>{status}</TooltipContent>
      </Tooltip>
      <span className="w-[68px] shrink-0 max-md:hidden">
        <CodeTypeTag type={type} />
      </span>
      <div className="flex min-w-0 flex-1 items-center gap-2 max-md:flex-wrap max-md:gap-y-1">
        <Link
          href={`/${props.projectSlug}/code/commit/${commit.sha}`}
          title={commit.subject}
          className="min-w-0 truncate outline-none focus-visible:underline max-md:w-full"
        >
          <span aria-hidden className="absolute inset-0" />
          {scope && <span className="text-muted-foreground">{scope}: </span>}
          <span className="font-medium">{text}</span>
        </Link>
        <span className="relative flex shrink-0 items-center gap-1.5">
          {commit.quests.map((quest) => (
            <CodeQuestChip
              key={quest.number}
              projectSlug={props.projectSlug}
              quest={quest}
            />
          ))}
          {props.live?.map((it) => (
            <CodeRefTag
              key={`${it.app} ${it.env}`}
              tone="success"
              title={`${it.app} ${it.env}`}
              icon={<Rocket className="size-3" />}
            >
              <span className="capitalize">{it.env}</span>
            </CodeRefTag>
          ))}
        </span>
      </div>
      {stat && (
        <>
          <CodeDelta
            additions={stat.additions}
            deletions={stat.deletions}
            className="max-lg:hidden"
          />
          <span className="text-muted-foreground w-16 shrink-0 text-end text-xs tabular-nums max-lg:hidden">
            {stat.files === 1
              ? tr("code.commits.files.one")
              : tr("code.commits.files", { args: [String(stat.files)] })}
          </span>
        </>
      )}
      <CodeAuthor commit={commit} />
      <span className="relative flex w-[84px] shrink-0 items-center justify-end font-mono text-xs max-md:hidden">
        <CopyButton
          value={commit.sha}
          size="icon-xs"
          variant="minimal"
          className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
          label={tr("code.commit.copySha")}
          tooltip
        />
        {commit.sha.slice(0, 7)}
      </span>
      <span className="text-muted-foreground w-10 shrink-0 text-end text-xs tabular-nums">
        {props.time}
      </span>
    </li>
  );
};

export default CodeCommitRow;
