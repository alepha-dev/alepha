import type { ReactElement } from "react";

import type { FolioGraphShape } from "./folioGraphModel.ts";

export interface FolioGraphMarkProps {
  shape: FolioGraphShape;
  radius: number;
  /**
   * Its directory's colour; a folio at the root wears none.
   */
  color?: string;
  current?: boolean;
}

/**
 * One folio in the graph, by what it is made of.
 */
const FolioGraphMark = (props: FolioGraphMarkProps): ReactElement => {
  const { radius, color } = props;
  if (props.shape === "dot") {
    return (
      <circle
        r={radius}
        className={props.current ? "fill-primary" : "fill-muted-foreground"}
        style={{ fill: color }}
      />
    );
  }
  // As much ink as the dot of the same radius.
  const side = radius * 1.75;
  const square = { x: -side / 2, y: -side / 2, width: side, height: side };
  return props.shape === "square" ? (
    <rect
      {...square}
      className={props.current ? "fill-primary" : "fill-muted-foreground"}
      style={{ fill: color }}
    />
  ) : (
    <rect
      {...square}
      strokeWidth={side * 0.18}
      className={
        props.current
          ? "fill-background stroke-primary"
          : "fill-background stroke-muted-foreground"
      }
      style={{ stroke: color }}
    />
  );
};

export default FolioGraphMark;
