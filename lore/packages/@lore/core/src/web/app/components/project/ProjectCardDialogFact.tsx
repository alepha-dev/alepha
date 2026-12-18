import type { ReactNode } from "react";

export interface ProjectCardDialogFactProps {
  label: string;
  children: ReactNode;
}

/**
 * One row of the card's facts: its label, then its value.
 */
const ProjectCardDialogFact = (props: ProjectCardDialogFactProps) => (
  <>
    <dt className="text-muted-foreground">{props.label}</dt>
    <dd className="min-w-0">{props.children}</dd>
  </>
);

export default ProjectCardDialogFact;
