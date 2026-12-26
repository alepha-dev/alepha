import { FilterSlot, Skeleton } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";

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
 *
 * `filterSlots` draws the bar's filters, for the same reason: the bar wraps
 * to two rows on a narrow board, and a skeleton bar of another width would
 * drop the columns by a row once the board loads.
 */
export interface KanbanBoardSkeletonProps {
  canManageColumns?: boolean;
  /**
   * How many filters the board's bar leads with: search, then Areas when the
   * project has areas, then Tags when it has tags. Three by default.
   */
  filterSlots?: number;
}

const KanbanBoardSkeleton = (props: KanbanBoardSkeletonProps) => {
  const { canManageColumns = false, filterSlots = 3 } = props;
  const { tr } = useI18n();
  return (
    <div
      data-testid="kanban-board-skeleton"
      aria-busy="true"
      className="flex flex-1 flex-col overflow-hidden"
    >
      {/* The board's filter bar, slot for slot (#Q4606): the same two
        `flex-wrap` groups, a `FilterSlot` per filter (the first as wide as
        the search placeholder) and the selects' own widths, so the
        placeholders wrap to a second row exactly where the real controls do
        and the column headers stay put when the board replaces them. */}
      <div className="border-border chrome flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-1.5">
        <div className="flex flex-1 flex-wrap items-center gap-2">
          {Array.from({ length: filterSlots }, (_, slot) => (
            <FilterSlot
              key={slot}
              fits={slot === 0 ? tr("kanban.filter.search") : undefined}
            >
              <Skeleton className="h-7 w-full" />
            </FilterSlot>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {/* Due, assignee and lanes, then the card style. */}
          <Skeleton className="h-7 w-40" />
          <Skeleton className="h-7 w-40" />
          <Skeleton className="h-7 w-40" />
          <Skeleton className="h-7 w-32" />
          {/* The toolbar spinner's slot, always there on the board. */}
          <div className="size-3.5" />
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
};

/**
 * Placeholder cards per column, in the board's default order: Draft, To do,
 * In Progress, Completed.
 */
const COLUMNS = [2, 3, 2, 1];

export default KanbanBoardSkeleton;
