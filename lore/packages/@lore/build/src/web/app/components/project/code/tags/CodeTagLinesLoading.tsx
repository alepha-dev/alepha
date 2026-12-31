import { Skeleton } from "@alepha/ui";

/**
 * Lines on the grid of a tag's commits while they are read: about what a tag
 * brings, so its place is close to the final one.
 */
const CodeTagLinesLoading = () => (
  <div aria-hidden className="border-t" data-testid="code-tag-loading">
    {WIDTHS.map((width) => (
      <div key={width} className="flex h-9 items-center border-b px-2">
        <Skeleton className="h-3.5" style={{ width: `${width}%` }} />
      </div>
    ))}
  </div>
);

export default CodeTagLinesLoading;

const WIDTHS = [62, 48, 71, 55, 66];
