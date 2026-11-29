import { Skeleton } from "@alepha/ui";

/**
 * The board's shape while its first read is in flight: the chrome filter bar
 * and four columns of placeholder cards, Draft first as the board's default
 * columns are (#E178), laid out as `KanbanBoard` lays out its own (the same
 * `min-w-[260px]` columns, a right border on all but the last, in a row that
 * scrolls sideways), so the real board replaces it in place rather than
 * after a blank page.
 *
 * `canManageColumns` draws the board's Add column strip after the last
 * column, which the board shows to a reader allowed to add one: without it
 * every column would narrow by its 40px once the board loads.
 */
const KanbanBoardSkeleton = ({
  canManageColumns = false,
}: {
  canManageColumns?: boolean;
}) => (
  <div
    data-testid="kanban-board-skeleton"
    aria-busy="true"
    className="flex flex-1 flex-col overflow-hidden"
  >
    <div className="border-border chrome flex shrink-0 items-center gap-2 border-b px-3 py-1.5">
      <Skeleton className="h-7 w-44" />
      <Skeleton className="h-7 w-36" />
      <Skeleton className="h-7 w-36" />
      <div className="ml-auto flex gap-1">
        <Skeleton className="h-7 w-20" />
        <Skeleton className="h-7 w-20" />
        <Skeleton className="h-7 w-20" />
      </div>
    </div>
    <div className="flex flex-1 overflow-x-auto overflow-y-hidden">
      {COLUMNS.map((cards, column) => (
        <div
          key={column}
          className={`relative flex min-w-[260px] flex-1 flex-col overflow-hidden ${
            column < COLUMNS.length - 1 ? "border-border border-r" : ""
          }`}
        >
          <div className="border-border flex items-center gap-2 border-b px-3 py-2">
            <Skeleton className="size-2 rounded-full" />
            <Skeleton className="h-4 w-24" />
            {/* The collapse button's 24px box, which sets the header's
                height on the board. */}
            <Skeleton className="ml-auto size-6 rounded-md" />
          </div>
          <div className="flex flex-col gap-1 p-1">
            {Array.from({ length: cards }, (_, card) => (
              <Skeleton key={card} className="h-14 w-full rounded-md" />
            ))}
          </div>
        </div>
      ))}
      {canManageColumns && (
        <div className="border-border flex w-10 shrink-0 flex-col items-center border-l py-2">
          <Skeleton className="size-4" />
        </div>
      )}
    </div>
  </div>
);

/**
 * Placeholder cards per column, in the board's default order: Draft, To do,
 * In Progress, Completed.
 */
const COLUMNS = [2, 3, 2, 1];

export default KanbanBoardSkeleton;
