import {
  Badge,
  cn,
  Popover,
  PopoverContent,
  PopoverTrigger,
  TimeAgo,
} from "@alepha/ui";
import {
  currentProjectAtom,
  hasCapability,
  type I18n,
  ProjectStatusBarButton,
  useRank,
} from "@lore/core/web";
import { DateTimeProvider } from "alepha/datetime";
import { useInject, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { AppWindow, ArrowUpRight } from "lucide-react";
import { useState } from "react";

import { currentInstancesAtom } from "../../../atoms/currentInstancesAtom.ts";
import { appLiveness } from "./appLiveness.ts";
import AppStatusDot from "./AppStatusDot.tsx";

/**
 * Apps health segment for the desktop project status bar (#Q5518), registered
 * by `@lore/ship`'s `DeployShell`. Reads `currentInstancesAtom` (already
 * loaded with the project) so it adds zero network requests.
 */
const StatusBarApps = () => {
  const { tr } = useI18n<I18n, "en">();
  const { can } = useRank();
  const dateTime = useInject(DateTimeProvider);
  const [project] = useStore(currentProjectAtom);
  const [instances] = useStore(currentInstancesAtom);
  const [open, setOpen] = useState(false);

  if (!project || !hasCapability(project, "ship") || !can("app:read")) {
    return null;
  }

  const copies = (instances ?? []).filter((it) => !it.ephemeral);
  if (copies.length === 0) {
    return null;
  }

  const now = dateTime.nowMillis();
  const rows = copies.map((copy) => ({
    copy,
    state: appLiveness(copy, now),
  }));
  const reporting = rows.filter((it) => it.state === "reporting").length;
  const silent = rows.filter((it) => it.state === "silent").length;
  const tracked = reporting + silent;

  const tone = silent > 0 ? "warning" : "default";
  const countText =
    tracked > 0 ? `${reporting}/${tracked}` : String(copies.length);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <ProjectStatusBarButton
            open={open}
            tone={tone}
            data-testid="status-bar-apps"
            aria-label={tr("statusBar.apps.title")}
          />
        }
      >
        <span
          className={cn(
            "inline-block size-1.5 shrink-0 rounded-full",
            silent > 0
              ? "bg-amber-500"
              : reporting > 0
                ? "bg-emerald-500"
                : "bg-muted-foreground/50",
          )}
          aria-hidden="true"
        />
        <AppWindow className="size-3 shrink-0" />
        <span>{countText}</span>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        sideOffset={6}
        className="w-80 p-0"
        data-testid="status-bar-apps-popover"
      >
        <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
          <span className="text-xs font-semibold">
            {tr("statusBar.apps.title")}
          </span>
          <span className="text-muted-foreground text-[11px] tabular-nums">
            {silent > 0
              ? tr("statusBar.apps.summarySilent", {
                  args: [String(reporting), String(silent)],
                })
              : tracked > 0
                ? tr("statusBar.apps.summaryReporting", {
                    args: [String(reporting), String(tracked)],
                  })
                : tr("statusBar.apps.summaryCopies", {
                    args: [String(copies.length)],
                  })}
          </span>
        </div>
        <ul className="divide-border/50 max-h-72 divide-y overflow-y-auto">
          {rows.map(({ copy, state }) => (
            <li key={copy.id}>
              <Link
                href={`/${project.slug}/apps/${encodeURIComponent(copy.app)}/${encodeURIComponent(copy.env)}`}
                onClick={() => setOpen(false)}
                className="hover:bg-hover-weak flex items-center justify-between gap-2 px-3 py-2 transition-colors"
                data-testid={`status-bar-app-${copy.app}-${copy.env}`}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <AppStatusDot state={state} />
                  <div className="flex min-w-0 flex-col">
                    <span className="truncate text-xs font-medium">
                      {copy.app}
                      <span className="text-muted-foreground font-normal">
                        /{copy.env}
                      </span>
                    </span>
                    <span className="text-muted-foreground text-[11px]">
                      {copy.sigil?.lastSeenAt ? (
                        <TimeAgo value={copy.sigil.lastSeenAt} />
                      ) : state === "silent" ? (
                        tr("apps.status.silent")
                      ) : (
                        tr("apps.status.none")
                      )}
                    </span>
                  </div>
                </div>
                {copy.version && (
                  <Badge
                    variant="tint"
                    tone="neutral"
                    className="h-4 shrink-0 px-1.5 font-mono text-[10px]"
                  >
                    {copy.version}
                  </Badge>
                )}
              </Link>
            </li>
          ))}
        </ul>
        <Link
          href={`/${project.slug}/apps`}
          onClick={() => setOpen(false)}
          className="text-muted-foreground hover:text-foreground flex items-center justify-center gap-1 border-t px-3 py-1.5 text-xs transition-colors"
          data-testid="status-bar-apps-all"
        >
          {tr("statusBar.apps.viewAll")}
          <ArrowUpRight className="size-3" />
        </Link>
      </PopoverContent>
    </Popover>
  );
};

export default StatusBarApps;
