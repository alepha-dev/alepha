import { cn } from "@alepha/ui";
import type { ReactNode } from "react";

export interface InspectorSectionProps {
  /**
   * Section heading, aligned 19 px from the inspector's start edge under the
   * first `PaneTabs` tab label.
   */
  title: ReactNode;
  /**
   * Optional action placed at the end of the title line.
   */
  action?: ReactNode;
  /**
   * Draw a 1 px `border-border` rule above this section (inset 19 px from each
   * edge, 12 px above the title) to separate it from the previous section.
   */
  separator?: boolean;
  children: ReactNode;
  className?: string;
}

/**
 * Shared titled section for right-hand workspace inspectors (Chat Members,
 * Agents Touched/Workspace/Session, and reference read panels — #Q5578,
 * #Q5579, #Q5583, folio #F1630).
 *
 * Uses plain rows on the page background with no bordered cards: a 13 px
 * medium title (`leading-[18px]`) over 30 px rows, aligned at 19 px from the
 * pane's start edge so titles, rows and separators line up with `PaneTabs`'s
 * first tab label (`ps-2.25` + `px-2.5` = 19 px).
 */
export const InspectorSection = (props: InspectorSectionProps) => (
  <section
    data-slot="inspector-section"
    className={cn("px-[19px]", props.className)}
  >
    {props.separator && <hr className="border-border mb-3 border-0 border-t" />}
    <div className="mb-1.5 flex items-center justify-between gap-2">
      <h3 className="text-foreground text-[13px] leading-[18px] font-medium">
        {props.title}
      </h3>
      {props.action}
    </div>
    <div className="flex flex-col">{props.children}</div>
  </section>
);
