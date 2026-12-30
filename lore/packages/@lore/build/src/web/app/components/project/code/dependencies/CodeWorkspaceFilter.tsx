import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  Segmented,
  useIsMobile,
} from "@alepha/ui";
import type { I18n } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { ChevronDown } from "lucide-react";

import type { CodeDependencyWorkspace } from "./codeDependencyGroups.ts";

export interface CodeWorkspaceFilterProps {
  workspaces: CodeDependencyWorkspace[];
  /**
   * The packages behind in the whole repository.
   */
  behind: number;
  /**
   * The workspace's folder; undefined for all of them.
   */
  value: string | undefined;
  onChange: (value: string | undefined) => void;
}

/**
 * One workspace's packages, or everyone's: segments while they fit, a menu
 * past that.
 */
const CodeWorkspaceFilter = (props: CodeWorkspaceFilterProps) => {
  const { tr } = useI18n<I18n, "en">();
  const mobile = useIsMobile();
  const options = [
    { value: ALL, label: tr("code.dependencies.all"), count: props.behind },
    ...props.workspaces.map((it) => ({
      value: `/${it.path}`,
      label: it.path || tr("code.dependencies.root"),
      count: it.behind,
    })),
  ];
  const value = props.value === undefined ? ALL : `/${props.value}`;
  const change = (next: string) =>
    props.onChange(next === ALL ? undefined : next.slice(1));
  if (!mobile && options.length <= SEGMENTS) {
    return (
      <Segmented
        size="sm"
        tone="neutral"
        aria-label={tr("code.dependencies.workspace")}
        value={value}
        onChange={change}
        options={options.map((it) => ({ ...it, count: it.count || undefined }))}
      />
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            size="sm"
            variant="outlined"
            aria-label={tr("code.dependencies.workspace")}
            className="min-w-0"
          />
        }
      >
        <span className="truncate">
          {options.find((it) => it.value === value)?.label}
        </span>
        <ChevronDown />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-80 overflow-y-auto">
        <DropdownMenuRadioGroup value={value} onValueChange={change}>
          {options.map((it) => (
            <DropdownMenuRadioItem key={it.value} value={it.value}>
              {it.label}
              {it.count > 0 && (
                <span className="text-muted-foreground ms-auto ps-4 tabular-nums">
                  {it.count}
                </span>
              )}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

export default CodeWorkspaceFilter;

const ALL = "*";
/**
 * How many options sit side by side in the toolbar.
 */
const SEGMENTS = 4;
