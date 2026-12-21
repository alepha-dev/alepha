import {
  Badge,
  cn,
  Popover,
  PopoverContent,
  PopoverTrigger,
  TimeAgo,
} from "@alepha/ui";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { ArrowUpRight, Server, Star } from "lucide-react";
import { useState } from "react";

import type { ProjectStatusBar } from "../../../../../api/schemas/projectStatusBarSchema.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import ProjectStatusBarButton from "./ProjectStatusBarButton.tsx";

export interface StatusBarMachinesProps {
  data?: ProjectStatusBar["machines"];
}

/**
 * Machines online vs offline segment for the project status bar (#Q5518),
 * on a phone too in its compact form (#Q5842). Clicking opens a popover listing every machine with live load,
 * running jobs, offline duration, and direct links to each machine console.
 */
const StatusBarMachines = (props: StatusBarMachinesProps) => {
  const { tr } = useI18n();
  const [project] = useStore(currentProjectAtom);
  const [open, setOpen] = useState(false);

  const data = props.data;
  if (!data || data.total === 0 || !project) {
    return null;
  }

  const tone =
    data.online === 0 ? "danger" : data.offline > 0 ? "warning" : "default";

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <ProjectStatusBarButton
            open={open}
            tone={tone}
            data-testid="status-bar-machines"
            aria-label={tr("statusBar.machines.title")}
          />
        }
      >
        <span
          className={cn(
            "inline-block size-1.5 shrink-0 rounded-full",
            data.online === 0
              ? "bg-danger"
              : data.offline > 0
                ? "bg-warning"
                : "bg-emerald-500",
          )}
          aria-hidden="true"
        />
        {/* The dot and the count say it on a phone (#Q5842). */}
        <Server className="size-3 shrink-0 max-md:hidden" />
        <span>
          {data.online}/{data.total}
        </span>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={8}
        arrow
        className="w-80 max-w-[calc(100vw-1rem)] p-0"
        data-testid="status-bar-machines-popover"
      >
        <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
          <span className="text-xs font-semibold">
            {tr("statusBar.machines.title")}
          </span>
          <span className="text-muted-foreground text-[11px] tabular-nums">
            {data.offline > 0
              ? tr("statusBar.machines.summaryMixed", {
                  args: [String(data.online), String(data.offline)],
                })
              : tr("statusBar.machines.summaryOnline", {
                  args: [String(data.online)],
                })}
          </span>
        </div>
        <ul className="divide-border/50 max-h-72 divide-y overflow-y-auto">
          {data.items.map((machine) => (
            <li key={machine.id}>
              <Link
                href={`/${project.slug}/machines/${encodeURIComponent(machine.slug)}`}
                onClick={() => setOpen(false)}
                className="hover:bg-hover-weak flex items-center justify-between gap-2 px-3 py-2 transition-colors"
                data-testid={`status-bar-machine-${machine.slug}`}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className={cn(
                      "inline-block size-2 shrink-0 rounded-full",
                      machine.online
                        ? "bg-emerald-500"
                        : "bg-danger ring-danger/30 ring-2",
                    )}
                    aria-hidden="true"
                  />
                  <div className="flex min-w-0 flex-col">
                    <span className="flex items-center gap-1 text-xs font-medium">
                      <span className="truncate">
                        {machine.label || machine.slug}
                      </span>
                      {machine.default && (
                        <Star className="text-warning-text size-3 shrink-0 fill-current" />
                      )}
                    </span>
                    <span className="text-muted-foreground text-[11px] tabular-nums">
                      {machine.online ? (
                        [
                          machine.cpu !== undefined && `CPU ${machine.cpu}%`,
                          machine.memory !== undefined &&
                            `RAM ${machine.memory}%`,
                          machine.disk !== undefined && `Disk ${machine.disk}%`,
                        ]
                          .filter(Boolean)
                          .join(" · ") || tr("statusBar.machines.online")
                      ) : machine.offlineSince ? (
                        <>
                          {tr("statusBar.machines.offlineSince")}{" "}
                          <TimeAgo value={machine.offlineSince} />
                        </>
                      ) : (
                        tr("statusBar.machines.offline")
                      )}
                    </span>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {machine.online && machine.maxJobs > 0 && (
                    <Badge
                      variant="tint"
                      tone={machine.runningJobs > 0 ? "info" : "neutral"}
                      className="h-4 px-1.5 text-[10px] tabular-nums"
                    >
                      {machine.runningJobs}/{machine.maxJobs}
                    </Badge>
                  )}
                  {machine.upgradable && (
                    <Badge
                      variant="tint"
                      tone="warning"
                      className="h-4 px-1.5 text-[10px]"
                    >
                      {tr("statusBar.machines.upgrade")}
                    </Badge>
                  )}
                </div>
              </Link>
            </li>
          ))}
        </ul>
        <Link
          href={`/${project.slug}/settings/machines`}
          onClick={() => setOpen(false)}
          className="text-muted-foreground hover:text-foreground flex items-center justify-center gap-1 border-t px-3 py-1.5 text-xs transition-colors"
          data-testid="status-bar-machines-all"
        >
          {tr("statusBar.machines.manage")}
          <ArrowUpRight className="size-3" />
        </Link>
      </PopoverContent>
    </Popover>
  );
};

export default StatusBarMachines;
