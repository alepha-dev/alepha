import { Skeleton } from "../core/Skeleton.tsx";

export interface DataTableMobileSkeletonProps {
  /**
   * Number of placeholder feed items to render while the first page loads.
   */
  rows?: number;
}

/**
 * Feed-shaped skeleton placeholders shown on mobile during `firstLoad` so the
 * layout does not jump from a table skeleton to a stacked feed list.
 */
export const DataTableMobileSkeleton = (
  props: DataTableMobileSkeletonProps,
) => {
  const count = props.rows ?? 4;
  return (
    <div
      data-slot="data-table-mobile-skeleton"
      aria-hidden
      className="divide-border divide-y"
    >
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="flex flex-col gap-2 px-3 py-3">
          <div className="flex items-start justify-between gap-2">
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-3 w-1/2" />
            </div>
            <Skeleton className="size-7 shrink-0 rounded-md" />
          </div>
          <div className="flex items-center gap-2 pt-0.5">
            <Skeleton className="h-5 w-20 rounded-full" />
            <Skeleton className="h-5 w-14 rounded-md" />
            <Skeleton className="ms-auto h-3 w-16" />
          </div>
        </div>
      ))}
    </div>
  );
};
