import { Skeleton } from "@alepha/ui";

import CodeTagLinesLoading from "./CodeTagLinesLoading.tsx";

/**
 * The Tags page before its first screen is known: two entries' worth of
 * lines, on the columns of `CodeTagEntry`.
 */
const CodeTagsLoading = () => (
  <div aria-hidden data-testid="code-tags-loading">
    {[0, 1].map((entry) => (
      <div
        key={entry}
        className="grid grid-cols-[170px_24px_minmax(0,1fr)] gap-x-4 max-md:grid-cols-[24px_minmax(0,1fr)]"
      >
        <div className="flex flex-col items-end gap-2 pt-1 max-md:hidden">
          <Skeleton className="h-5 w-20" />
          <Skeleton className="h-3.5 w-24" />
        </div>
        <div className="flex justify-center pt-0.5">
          <Skeleton className="size-6 rounded-full" />
        </div>
        <div className="min-w-0 pb-10">
          <div className="mb-2 flex h-7 items-center">
            <Skeleton className="h-4 w-28" />
          </div>
          <CodeTagLinesLoading />
        </div>
      </div>
    ))}
  </div>
);

export default CodeTagsLoading;
