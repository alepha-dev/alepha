import { Button } from "@alepha/ui";
import type { I18n } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { Tag } from "lucide-react";

import { codeCompareHref } from "../codeHref.ts";

export interface CodeCommitTagRowProps {
  projectSlug: string;
  name: string;
  /**
   * What the history has since this tag, said on its newest one only.
   */
  since?: { commits: number; revision: string };
}

/**
 * A tag on the timeline, above the commit it names.
 */
const CodeCommitTagRow = (props: CodeCommitTagRowProps) => {
  const { tr } = useI18n<I18n, "en">();
  return (
    <li
      className="relative flex h-10 items-center gap-3 ps-[13px] pe-5"
      data-testid="code-commits-tag"
    >
      <span
        aria-hidden
        className="bg-border absolute inset-y-0 start-[25px] w-px"
      />
      <span className="bg-background relative flex size-[26px] items-center justify-center rounded-full border text-[var(--fi-amber)]">
        <Tag aria-hidden className="size-3.5" />
      </span>
      <Link
        href={`/${props.projectSlug}/code/tags`}
        className="text-sm font-semibold hover:underline"
      >
        {props.name}
      </Link>
      <span aria-hidden className="bg-border h-px flex-1" />
      {props.since && props.since.commits > 0 && (
        <Button
          size="xs"
          variant="minimal"
          nativeButton={false}
          render={
            <Link
              href={codeCompareHref(
                props.projectSlug,
                props.name,
                props.since.revision,
              )}
            />
          }
        >
          {props.since.commits === 1
            ? tr("code.commits.since.one")
            : tr("code.commits.since", { args: [String(props.since.commits)] })}
        </Button>
      )}
    </li>
  );
};

export default CodeCommitTagRow;
