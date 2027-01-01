import { Badge, cn, Popover, PopoverContent, PopoverTrigger } from "@alepha/ui";
import {
  capabilityOption,
  currentProjectAtom,
  ProjectStatusBarButton,
  useRank,
} from "@lore/core/web";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { ArrowUpRight, Flag } from "lucide-react";
import { useState } from "react";

import type { ReleaseResource } from "../../../../../api/schemas/releaseResourceSchema.ts";
import { currentReleasesAtom } from "../../../atoms/currentReleasesAtom.ts";

/**
 * Active release segment for the desktop project status bar (#Q5518),
 * registered by `@lore/plan`'s `WorkShell`. Reads `currentReleasesAtom`
 * (already loaded with the project) so it adds zero network requests.
 */
const StatusBarRelease = () => {
  const { tr } = useI18n();
  const { can } = useRank();
  const [project] = useStore(currentProjectAtom);
  const [releases] = useStore(currentReleasesAtom);
  const [open, setOpen] = useState(false);

  if (
    !project ||
    !capabilityOption(project, "plan", "releases") ||
    !can("release:read")
  ) {
    return null;
  }

  // A draft is planned for later (#Q6382): never the active release.
  const openReleases = (releases ?? []).filter(
    (it) => !it.releasedAt && !it.draftAt,
  );
  if (openReleases.length === 0) {
    return null;
  }

  const active =
    openReleases.find((it) => Boolean(it.defaultSince)) ?? openReleases[0]!;
  const otherOpen = openReleases.filter((it) => it.id !== active.id);
  const { completed, inProgress, shelved, total } = active.progress;
  const remaining = Math.max(0, total - completed - inProgress);
  const pct = total > 0 ? Math.round((completed / total) * 100) : 0;
  const readyToPublish = total > 0 && completed === total;

  const releaseLabel = (rel: ReleaseResource) =>
    rel.tag ?? rel.title ?? `#${rel.number}`;
  const releaseHref = (rel: ReleaseResource) =>
    rel.tag
      ? `/${project.slug}/releases/${encodeURIComponent(rel.tag)}`
      : `/${project.slug}/releases`;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <ProjectStatusBarButton
            open={open}
            tone={readyToPublish ? "success" : "default"}
            data-testid="status-bar-release"
            aria-label={tr("statusBar.release.title")}
          />
        }
      >
        <Flag
          className={cn(
            "size-3 shrink-0",
            !readyToPublish && "text-warning-text",
          )}
        />
        <span className="max-w-28 truncate">{releaseLabel(active)}</span>
        <span
          className="bg-muted inline-flex h-1.5 w-7 overflow-hidden rounded-full"
          aria-hidden="true"
        >
          <span
            className={cn(
              "h-full rounded-full transition-all",
              readyToPublish ? "bg-emerald-500" : "bg-primary",
            )}
            style={{ width: `${pct}%` }}
          />
        </span>
        <span>{pct}%</span>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={8}
        arrow
        className="w-72 p-0"
        data-testid="status-bar-release-popover"
      >
        <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="truncate font-mono text-xs font-semibold">
              {releaseLabel(active)}
            </span>
            {active.defaultSince && (
              <Badge
                variant="tint"
                tone="info"
                className="h-4 px-1.5 text-[10px]"
              >
                {tr("statusBar.release.default")}
              </Badge>
            )}
          </div>
          {readyToPublish ? (
            <Badge
              variant="tint"
              tone="success"
              className="h-4 shrink-0 px-1.5 text-[10px]"
            >
              {tr("statusBar.release.ready")}
            </Badge>
          ) : (
            <span className="text-muted-foreground text-xs font-medium tabular-nums">
              {pct}%
            </span>
          )}
        </div>
        <div className="flex flex-col gap-2.5 px-3 py-2.5">
          <div className="bg-muted h-1.5 w-full overflow-hidden rounded-full">
            <div
              className={cn(
                "h-full rounded-full transition-all",
                readyToPublish ? "bg-emerald-500" : "bg-primary",
              )}
              style={{ width: `${pct}%` }}
            />
          </div>
          <div className="grid grid-cols-3 gap-1.5 text-center text-[11px] tabular-nums">
            <div className="bg-muted/40 rounded px-1.5 py-1">
              <div className="text-foreground font-semibold">{completed}</div>
              <div className="text-muted-foreground text-[10px]">
                {tr("statusBar.release.done")}
              </div>
            </div>
            <div className="bg-muted/40 rounded px-1.5 py-1">
              <div className="text-foreground font-semibold">{inProgress}</div>
              <div className="text-muted-foreground text-[10px]">
                {tr("statusBar.release.inProgress")}
              </div>
            </div>
            <div className="bg-muted/40 rounded px-1.5 py-1">
              <div className="text-foreground font-semibold">{remaining}</div>
              <div className="text-muted-foreground text-[10px]">
                {tr("statusBar.release.open")}
              </div>
            </div>
          </div>
          {shelved > 0 && (
            <div className="text-muted-foreground text-[11px] tabular-nums">
              {tr("statusBar.release.shelved", { args: [String(shelved)] })}
            </div>
          )}
          {otherOpen.length > 0 && (
            <div className="border-t pt-2">
              <div className="text-muted-foreground mb-1 text-[10px] font-medium uppercase">
                {tr("statusBar.release.otherOpen")}
              </div>
              <ul className="flex flex-col gap-0.5">
                {otherOpen.slice(0, 4).map((rel) => {
                  const relPct =
                    rel.progress.total > 0
                      ? Math.round(
                          (rel.progress.completed / rel.progress.total) * 100,
                        )
                      : 0;
                  return (
                    <li key={rel.id}>
                      <Link
                        href={releaseHref(rel)}
                        onClick={() => setOpen(false)}
                        className="hover:bg-hover-weak flex items-center justify-between rounded px-1.5 py-1 text-xs tabular-nums transition-colors"
                      >
                        <span className="truncate font-mono">
                          {releaseLabel(rel)}
                        </span>
                        <span className="text-muted-foreground">{relPct}%</span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>
        <Link
          href={releaseHref(active)}
          onClick={() => setOpen(false)}
          className="text-muted-foreground hover:text-foreground flex items-center justify-center gap-1 border-t px-3 py-1.5 text-xs transition-colors"
          data-testid="status-bar-release-open"
        >
          {tr("statusBar.release.openRelease")}
          <ArrowUpRight className="size-3" />
        </Link>
      </PopoverContent>
    </Popover>
  );
};

export default StatusBarRelease;
