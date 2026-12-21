import type { ReactNode } from "react";

export interface ReportsGridProps {
  children: ReactNode;
}

/**
 * The grid every Reports tab lays its tiles on (#Q5972): four columns, the
 * dashboard's row height, two then one as the page narrows.
 *
 * It answers its own width rather than the window's: the sidebar and the
 * assistant's pane both take from it.
 */
const ReportsGrid = (props: ReportsGridProps) => {
  return (
    <div className="@container">
      <div
        data-testid="reports-grid"
        className="grid auto-rows-[168px] grid-cols-1 gap-3 @min-[641px]:grid-cols-2 @min-[1101px]:grid-cols-4"
      >
        {props.children}
      </div>
    </div>
  );
};

export default ReportsGrid;
