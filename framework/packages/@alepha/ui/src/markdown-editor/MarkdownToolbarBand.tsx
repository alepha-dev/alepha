import type { ReactNode } from "react";

export interface MarkdownToolbarBandProps {
  /**
   * Pull the bar out to the framed editor's edges (`p-3`). Omit on bare
   * surfaces that have no surrounding frame padding.
   */
  flush?: boolean;
  /**
   * Toolbar contents shown in edit mode. Empty in view mode so the layout
   * height stays identical when toggling preview.
   */
  children?: ReactNode;
}

/**
 * Shared top strip across a markdown editor reserving consistent height and
 * space for an overlaid mode toggle in both edit and preview modes.
 */
export const MarkdownToolbarBand = (props: MarkdownToolbarBandProps) => {
  return (
    <div
      data-testid="markdown-toolbar-band"
      className={`border-border mb-2 flex min-h-8 flex-wrap items-center gap-0.5 border-b px-2 pr-10 ${props.flush ? "-mx-3 -mt-3" : ""}`}
    >
      {props.children}
    </div>
  );
};
