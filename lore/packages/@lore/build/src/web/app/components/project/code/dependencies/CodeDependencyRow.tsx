import { cn, TimeAgo } from "@alepha/ui";
import type { I18n } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { Pin } from "lucide-react";

import type { CodeDependencyResource } from "../../../../../../api/schemas/codeDependencySchema.ts";
import CodeDependencyVersion from "./CodeDependencyVersion.tsx";

export interface CodeDependencyRowProps {
  dependency: CodeDependencyResource;
  selected: boolean;
  /**
   * One of a family, drawn under its line.
   */
  nested?: boolean;
  onSelect: () => void;
}

/**
 * One package: where it is used, what is installed and what npm has.
 */
const CodeDependencyRow = (props: CodeDependencyRowProps) => {
  const { tr } = useI18n<I18n, "en">();
  const { dependency } = props;
  const first = dependency.usedIn[0]!;
  const more = dependency.usedIn.length - 1;
  const dev = dependency.usedIn.every((it) => it.dev);
  const pinned = dependency.usedIn.some((it) => it.pinnedBy);
  return (
    <li>
      <button
        type="button"
        aria-pressed={props.selected}
        onClick={props.onSelect}
        data-testid="code-dependency-row"
        className={cn(
          "hover:bg-hover-weak focus-visible:ring-ring/50 flex h-9 w-full items-center gap-3 px-5 text-start text-[13px] outline-none focus-visible:ring-[3px] focus-visible:ring-inset max-sm:px-3",
          props.selected && "bg-hover",
        )}
      >
        <span
          className={cn(
            "flex min-w-0 flex-1 items-center gap-2",
            props.nested ? "ps-12 max-sm:ps-6" : "ps-6 max-sm:ps-0",
          )}
        >
          <span className="truncate font-medium">{dependency.name}</span>
          {dev && (
            <span className="text-muted-foreground shrink-0 text-xs">
              {tr("code.dependencies.dev")}
            </span>
          )}
          {pinned && (
            <Pin
              role="img"
              aria-label={tr("code.dependencies.pinned")}
              className="text-muted-foreground size-3 shrink-0"
            />
          )}
        </span>
        <span className="text-muted-foreground w-44 shrink-0 truncate text-xs max-lg:hidden">
          {first.manifest}
          {more > 0 && ` +${more}`}
        </span>
        <span className="text-muted-foreground w-24 shrink-0 truncate font-mono text-xs max-sm:hidden">
          <span className="sr-only">{tr("code.dependencies.installed")} </span>
          {dependency.installed}
        </span>
        <span className="w-24 shrink-0 truncate max-sm:text-end">
          <span className="sr-only">{tr("code.dependencies.latest")} </span>
          {dependency.latest ? (
            <CodeDependencyVersion
              installed={dependency.installed}
              latest={dependency.latest}
              update={dependency.update}
            />
          ) : (
            dependency.unknown && (
              <span className="text-muted-foreground text-xs">
                {tr(`code.dependencies.unknown.${dependency.unknown}`)}
              </span>
            )
          )}
        </span>
        <span className="text-muted-foreground w-14 shrink-0 text-end text-xs tabular-nums max-sm:hidden">
          {dependency.behindSince && (
            <TimeAgo compact value={dependency.behindSince} />
          )}
        </span>
      </button>
    </li>
  );
};

export default CodeDependencyRow;
