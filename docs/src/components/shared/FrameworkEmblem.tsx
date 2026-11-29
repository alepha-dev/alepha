import type { CSSProperties } from "react";

import { FrameworkEmblemRenderer } from "./emblem/FrameworkEmblemRenderer.ts";
import { useEmblemCanvas } from "./emblem/useEmblemCanvas.ts";

export interface FrameworkEmblemProps {
  className?: string;
  size?: number;
  /**
   * Lean toward the pointer, anywhere on the page.
   */
  follow?: boolean;
}

const create = (canvas: HTMLCanvasElement, options: { follow?: boolean }) =>
  new FrameworkEmblemRenderer(canvas, options);

/**
 * Emblem of the Alepha framework: a cube of glass modules that keeps solving
 * itself, with more modules in orbit around it. Drawn live on a canvas by
 * `FrameworkEmblemRenderer`, the sibling of Lore's fairy.
 */
const FrameworkEmblem = (props: FrameworkEmblemProps) => {
  const size = props.size ?? 140;
  const ref = useEmblemCanvas(create, { follow: props.follow });
  return (
    <canvas
      ref={ref}
      role="img"
      aria-label="Alepha Framework"
      style={{ "--emblem-size": `${size}px` } as CSSProperties}
      className={`eco-emblem eco-emblem-framework${props.className ? ` ${props.className}` : ""}`}
    />
  );
};

export default FrameworkEmblem;
