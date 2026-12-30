import { cn, TimeAgo } from "@alepha/ui";
import type { I18n } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";

import type { CodeDependencies } from "../../../../../../api/schemas/codeDependenciesSchema.ts";
import FileIcon from "../icons/FileIcon.tsx";
import {
  type CodeDependencyGroupKey,
  isDependencyBehind,
} from "./codeDependencyGroups.ts";
import { CODE_DEPENDENCY_TONES } from "./codeDependencyTones.ts";

export interface CodeDependencySummaryProps {
  dependencies: CodeDependencies;
}

/**
 * How much is behind, as a count and as a bar, and what was read.
 */
const CodeDependencySummary = (props: CodeDependencySummaryProps) => {
  const { tr } = useI18n<I18n, "en">();
  const { packages, lockfile, checkedAt, checking } = props.dependencies;
  const behind = packages.filter(isDependencyBehind).length;
  const parts = BAR.map((key) => ({
    key,
    count: packages.filter((it) => it.update === key).length,
  })).filter((it) => it.count > 0);
  return (
    <div
      className="flex h-11 shrink-0 items-center gap-3 border-b px-5 text-[13px] max-sm:px-3"
      data-testid="code-dependencies-summary"
    >
      <span className="shrink-0 font-medium tabular-nums">
        {behind === 0
          ? tr("code.dependencies.behind.none")
          : tr("code.dependencies.behind", {
              args: [String(behind), String(packages.length)],
            })}
      </span>
      <span
        role="img"
        aria-label={parts
          .map((it) => `${tr(`code.dependencies.group.${it.key}`)} ${it.count}`)
          .join(", ")}
        className="flex h-1.5 w-40 shrink-0 gap-px overflow-hidden rounded-full max-sm:w-16"
      >
        {parts.map((it) => (
          <span
            key={it.key}
            className={cn("h-full", CODE_DEPENDENCY_TONES[it.key].fill)}
            style={{ flexGrow: it.count }}
          />
        ))}
      </span>
      <span className="text-muted-foreground ms-auto flex min-w-0 items-center gap-3 text-xs">
        {lockfile && (
          <span className="flex items-center gap-1.5 max-md:hidden">
            <FileIcon path={lockfile} />
            {lockfile}
          </span>
        )}
        <span className="truncate">
          {checking
            ? tr("code.dependencies.checking")
            : checkedAt && (
                <>
                  {tr("code.dependencies.checked")}{" "}
                  <TimeAgo value={checkedAt} />
                </>
              )}
        </span>
      </span>
    </div>
  );
};

export default CodeDependencySummary;

const BAR: CodeDependencyGroupKey[] = [
  "major",
  "minor",
  "patch",
  "unknown",
  "same",
];
