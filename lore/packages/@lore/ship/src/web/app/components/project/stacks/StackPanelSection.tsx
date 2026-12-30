import type { ReactNode } from "react";

export interface StackPanelSectionProps {
  label: string;
  children: ReactNode;
  "data-testid"?: string;
}

/**
 * One labelled block of a side panel, under a line.
 */
const StackPanelSection = (props: StackPanelSectionProps) => (
  <section className="border-t p-4" data-testid={props["data-testid"]}>
    <h3 className="text-muted-foreground mb-2 text-xs">{props.label}</h3>
    {props.children}
  </section>
);

export default StackPanelSection;
