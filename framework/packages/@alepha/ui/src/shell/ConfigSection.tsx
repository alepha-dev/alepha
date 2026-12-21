import type { ReactNode } from "react";

import { cn } from "../core/utils.ts";

export interface ConfigSectionProps {
  /**
   * What the section governs: "Engine", "Persona".
   */
  title: ReactNode;
  /**
   * A line or two on what these fields change, under the title.
   */
  description?: ReactNode;
  /**
   * Its fields, stacked.
   */
  children?: ReactNode;
  /**
   * A stable, locale-free slug, so `#id` scrolls to the section.
   */
  id?: string;
  className?: string;
  "data-testid"?: string;
}

/**
 * One row of a `ConfigLayout`: the title and description on the
 * start side (a fixed `16rem` column from `md` up), the fields on the end
 * side, the two stacked on a phone. Rows are divided by a rule.
 */
export const ConfigSection = (props: ConfigSectionProps) => (
  <section
    id={props.id}
    data-slot="config-section"
    data-testid={props["data-testid"]}
    className={cn(
      "grid scroll-mt-4 gap-4 py-6 md:grid-cols-[16rem_minmax(0,1fr)] md:gap-8",
      props.className,
    )}
  >
    <div className="flex flex-col gap-1">
      <h2 className="text-sm font-semibold">{props.title}</h2>
      {props.description && (
        <p className="text-muted-foreground text-xs leading-relaxed">
          {props.description}
        </p>
      )}
    </div>
    <div
      data-slot="config-section-body"
      className="flex min-w-0 flex-col gap-4"
    >
      {props.children}
    </div>
  </section>
);
