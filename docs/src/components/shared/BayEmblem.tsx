import type { CSSProperties } from "react";

import { BayEmblemRenderer } from "./emblem/BayEmblemRenderer.ts";
import { useEmblemCanvas } from "./emblem/useEmblemCanvas.ts";

export interface BayEmblemProps {
  className?: string;
  size?: number;
  /**
   * Lean toward the pointer, anywhere on the page.
   */
  follow?: boolean;
}

const create = (canvas: HTMLCanvasElement, options: { follow?: boolean }) =>
  new BayEmblemRenderer(canvas, options);

/**
 * Emblem of Alepha Bay: a sloop riding in a calm bay, two more sailing along
 * the horizon past a harbour light. Drawn live on a canvas by
 * `BayEmblemRenderer`, the sibling of Lore's fairy.
 */
const BayEmblem = (props: BayEmblemProps) => {
  const size = props.size ?? 140;
  const ref = useEmblemCanvas(create, { follow: props.follow });
  return (
    <canvas
      ref={ref}
      role="img"
      aria-label="Alepha Bay"
      style={{ "--emblem-size": `${size}px` } as CSSProperties}
      className={`eco-emblem eco-emblem-bay${props.className ? ` ${props.className}` : ""}`}
    />
  );
};

export default BayEmblem;
