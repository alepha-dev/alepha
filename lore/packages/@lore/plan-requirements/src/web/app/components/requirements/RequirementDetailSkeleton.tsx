import { Skeleton } from "@alepha/ui";

/**
 * The detail pane while its requirement is read (#Q6537): it holds the pane's
 * place, so the list beside it does not move when the requirement arrives.
 */
const RequirementDetailSkeleton = () => {
  return (
    <div
      className="flex flex-col gap-4 p-4"
      aria-busy="true"
      data-testid="requirement-detail-skeleton"
    >
      <Skeleton className="h-6 w-1/2" />
      <Skeleton className="h-7 w-full" />
      <Skeleton className="h-4 w-2/3" />
      <Skeleton className="h-4 w-1/2" />
      <Skeleton className="h-20 w-full" />
      <Skeleton className="h-20 w-full" />
    </div>
  );
};

export default RequirementDetailSkeleton;
