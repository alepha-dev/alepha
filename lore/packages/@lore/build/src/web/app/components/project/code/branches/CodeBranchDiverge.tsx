import type { I18n } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";

import type { CodeBranch } from "../../../../../../api/schemas/codeBranchSchema.ts";

export interface CodeBranchDivergeProps {
  branch: CodeBranch;
}

/**
 * How far a branch and the default one are apart, both sides drawn from one
 * line and on one scale, so two branches compare at a glance.
 */
const CodeBranchDiverge = (props: CodeBranchDivergeProps) => {
  const { tr, l } = useI18n<I18n, "en">();
  const { branch } = props;
  if (branch.indexing) {
    return (
      <span className="text-muted-foreground w-[200px] shrink-0 text-center text-[11px] max-lg:hidden">
        {tr("code.repo.indexing")}
      </span>
    );
  }
  const behind = `${l(branch.behind)}${branch.behindCapped ? "+" : ""}`;
  const ahead = `${l(branch.ahead)}${branch.aheadCapped ? "+" : ""}`;
  return (
    <span
      role="img"
      aria-label={tr("code.branches.counts", { args: [ahead, behind] })}
      data-testid="code-branch-counts"
      className="relative grid w-[200px] shrink-0 grid-cols-2 items-center text-[11px] tabular-nums max-lg:hidden"
    >
      <span className="flex items-center justify-end gap-1.5">
        <span className="text-muted-foreground">{behind}</span>
        <span
          className="bg-muted-foreground/35 h-1.5 rounded-s-full"
          style={{ width: widthOf(branch.behind) }}
        />
      </span>
      <span className="flex items-center gap-1.5">
        <span
          className="bg-primary h-1.5 rounded-e-full"
          style={{ width: widthOf(branch.ahead) }}
        />
        <span>{ahead}</span>
      </span>
      <span
        aria-hidden
        className="bg-foreground/50 absolute inset-y-[-3px] start-1/2 w-px"
      />
    </span>
  );
};

export default CodeBranchDiverge;

/**
 * By the square root: one commit is seen, and a hundred still fit.
 */
const widthOf = (count: number): string =>
  `${Math.min(64, count ? 8 + Math.sqrt(count) * 14 : 0)}px`;
