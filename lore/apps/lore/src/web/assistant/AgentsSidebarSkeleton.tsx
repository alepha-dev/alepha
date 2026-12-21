import { cn, SidebarGroupContent, SidebarMenu, Skeleton } from "@alepha/ui";

/**
 * Two groups of session rows' worth of placeholders while the first page of
 * sessions loads (#Q5799): a header the height of `AgentsGroupHeader` (h-7)
 * and rows the height of a session row (h-8), in the same paddings, so
 * nothing moves when the real groups replace them.
 */
const AgentsSidebarSkeleton = () => (
  <div data-testid="agents-sidebar-skeleton" aria-hidden="true">
    {SKELETON_GROUPS.map((group) => (
      <div
        key={group.header}
        className="relative flex w-full min-w-0 flex-col px-2 py-0.5 pb-3"
      >
        <div className="flex h-7 items-center px-2">
          <Skeleton className={cn("bg-hover h-3", group.header)} />
        </div>
        <SidebarGroupContent>
          <SidebarMenu>
            {group.rows.map((width) => (
              <li
                key={width}
                data-testid="agents-session-skeleton"
                className="flex h-8 items-center px-2"
              >
                <Skeleton className={cn("bg-hover h-3.5", width)} />
              </li>
            ))}
          </SidebarMenu>
        </SidebarGroupContent>
      </div>
    ))}
  </div>
);

export default AgentsSidebarSkeleton;

/**
 * The placeholder groups: a header width, then one width per row.
 */
const SKELETON_GROUPS = [
  { header: "w-12", rows: ["w-4/5", "w-3/5", "w-2/3"] },
  { header: "w-16", rows: ["w-3/4", "w-1/2", "w-2/3", "w-3/5"] },
];
