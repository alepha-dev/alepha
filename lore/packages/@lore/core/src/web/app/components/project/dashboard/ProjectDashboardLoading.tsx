import { Skeleton } from "@alepha/ui";

/**
 * The board before its first read (or computed stream) lands.
 *
 * ⚠️ Not the empty state. Zero cards because nothing is read yet and zero
 * cards because the project has none were the same render, so every open
 * flashed the centred Add card for as long as the read took. This holds the
 * grid's exact track shape while `ProjectDashboard` reserves the header bar
 * height above `dashboard-page`, so the board drops into place with zero
 * vertical layout shift (#Q5633).
 */
const ProjectDashboardLoading = () => {
  return (
    <div data-testid="dashboard-loading" aria-busy="true">
      <div className="grid auto-rows-[168px] grid-cols-1 items-stretch gap-3 max-sm:auto-rows-[minmax(min-content,auto)] sm:grid-cols-[repeat(auto-fill,minmax(clamp(216px,15cqw,300px),1fr))]">
        {TILES.map((tile) => (
          <Skeleton
            key={tile}
            className="h-full w-full rounded-xl max-sm:min-h-28"
          />
        ))}
      </div>
    </div>
  );
};

/**
 * Four tiles: one row at the usual width, never a guess at the real count.
 */
const TILES = [0, 1, 2, 3];

export default ProjectDashboardLoading;
