import {
  cn,
  Segmented,
  type SegmentedOption,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";

import type {
  ProjectModeContribution,
  ProjectModeDot,
} from "../../registries/ProjectShellRegistry.ts";
import type { ProjectShellContext } from "./capabilityNav.ts";

export interface ProjectModeSwitchProps {
  modes: ProjectModeContribution[];
  activeMode: string;
  context: ProjectShellContext;
  /**
   * Each mode's target, by mode key (#Q5775): every segment and rail icon is
   * an `<a href>`, so a middle click, a Ctrl/Cmd click or "Open link in new
   * tab" opens the mode in a new tab.
   */
  hrefs: Record<string, string>;
  /**
   * A plain click on an inactive mode, which navigates in place.
   */
  onSelect: (mode: ProjectModeContribution) => void;
}

/**
 * The Project / Chat / Agents segmented switch inside the project block at the
 * top of the sidebar (#Q5577).
 *
 * Expanded, it renders a neutral frameless `Segmented` control; collapsed to
 * the icon rail (`group-data-[collapsible=icon]`), it swaps to stacked icon
 * links with tooltips so every mode stays one click away. Every mode is a
 * real link (#Q5775): a plain click navigates in place through `onSelect`, a
 * modified or middle click is the browser's.
 */
const ProjectModeSwitch = (props: ProjectModeSwitchProps) => {
  const { tr } = useI18n();

  if (props.modes.length < 2) {
    return null;
  }

  const options: SegmentedOption[] = props.modes.map((mode) => {
    const label = tr(mode.labelKey);
    const dot = mode.dot?.(props.context);
    const count = mode.count?.(props.context);

    return {
      value: mode.key,
      href: props.hrefs[mode.key],
      count,
      label: dot ? (
        <span className="inline-flex min-w-0 items-center gap-1">
          <span className="truncate">{label}</span>
          <span
            data-slot="project-mode-dot"
            data-state={dot}
            className={cn("size-1.5 shrink-0 rounded-full", DOT_COLOR[dot])}
          />
        </span>
      ) : (
        <span className="truncate">{label}</span>
      ),
    };
  });

  const handleChange = (nextKey: string) => {
    if (nextKey === props.activeMode) return;
    const target = props.modes.find((mode) => mode.key === nextKey);
    if (target) props.onSelect(target);
  };

  // On a phone the sidebar is a sheet, and a mode swaps the nav that sheet
  // shows: following a mode link must not close it (#Q5824), as the
  // Settings cog's does not.
  return (
    <div data-sidebar-keep-open="" className="contents">
      <div className="group-data-[collapsible=icon]:hidden">
        <Segmented
          fullWidth
          size="sm"
          tone="neutral"
          variant="ghost"
          aria-label={tr("project.mode.switch")}
          data-testid="project-mode-switch"
          className="[&_[data-slot=segmented-count]]:ms-1 [&_[data-slot=segmented-item]]:px-1.5"
          options={options}
          value={props.activeMode}
          onChange={handleChange}
        />
      </div>

      <div
        data-testid="project-mode-icons"
        className="hidden group-data-[collapsible=icon]:flex group-data-[collapsible=icon]:flex-col group-data-[collapsible=icon]:items-center group-data-[collapsible=icon]:gap-1"
      >
        {props.modes.map((mode) => {
          const Icon = mode.icon;
          const active = mode.key === props.activeMode;
          const label = tr(mode.labelKey);
          const dot = mode.dot?.(props.context);
          const count = mode.count?.(props.context);
          const hasIndicator = dot !== undefined || count !== undefined;
          const indicatorColor = dot ? DOT_COLOR[dot] : "bg-primary";

          return (
            <Tooltip key={mode.key}>
              <TooltipTrigger
                render={
                  <a
                    href={props.hrefs[mode.key]}
                    aria-label={label}
                    aria-current={active ? "page" : undefined}
                    data-testid={`project-mode-icon-${mode.key}`}
                    data-active={active || undefined}
                    onClick={(event) => {
                      // A modified or middle click opens a new tab: the
                      // browser's. A plain one navigates in place.
                      if (
                        event.button !== 0 ||
                        event.metaKey ||
                        event.ctrlKey ||
                        event.shiftKey ||
                        event.altKey
                      ) {
                        return;
                      }
                      event.preventDefault();
                      handleChange(mode.key);
                    }}
                    className={cn(
                      "focus-visible:ring-ring/50 relative flex size-8 items-center justify-center rounded-md transition-colors outline-none focus-visible:ring-2",
                      active
                        ? "bg-hover text-foreground font-medium"
                        : "text-muted-foreground hover:bg-hover-weak hover:text-foreground",
                    )}
                  />
                }
              >
                <Icon className="size-4" />
                {hasIndicator && (
                  <span
                    data-slot="project-mode-collapsed-dot"
                    className={cn(
                      "ring-sidebar absolute top-1 right-1 size-1.5 rounded-full ring-1",
                      indicatorColor,
                    )}
                  />
                )}
              </TooltipTrigger>
              <TooltipContent side="right">
                {count !== undefined ? `${label} (${count})` : label}
              </TooltipContent>
            </Tooltip>
          );
        })}
      </div>
    </div>
  );
};

/**
 * An unread answer wears the colour of an unread count.
 */
const DOT_COLOR: Record<ProjectModeDot, string> = {
  running: "bg-success-text",
  waiting: "bg-warning-text",
  unread: "bg-primary",
};

export default ProjectModeSwitch;
