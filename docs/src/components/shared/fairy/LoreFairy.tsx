import { useEffect, useRef } from "react";

import { type LoreSpriteMood, LoreSpriteMoods } from "./LoreSpriteMoods.ts";
import { LoreSpritePortraitRenderer } from "./LoreSpritePortraitRenderer.ts";
import type { LoreSpriteSeekingLook } from "./LoreSpriteSeekingRenderer.ts";

export interface LoreFairyProps {
  className?: string;
  follow?: boolean;
  mood?: LoreSpriteMood;
  look?: LoreSpriteSeekingLook;
  portrait?: boolean;
  label?: string;
}

/**
 * Mounts the real `LoreSpriteRenderer` companion on a `<canvas>`, preserving
 * every wing curve, circuit trace, saccade, dust mote, and dual-mode light/ink
 * transition from Lore without redrawing anything.
 */
const LoreFairy = (props: LoreFairyProps) => {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    if (
      typeof CanvasRenderingContext2D === "undefined" ||
      typeof ResizeObserver === "undefined" ||
      typeof IntersectionObserver === "undefined"
    ) {
      return;
    }
    const renderer = props.portrait
      ? new LoreSpritePortraitRenderer(canvas, {})
      : LoreSpriteMoods.create(
          canvas,
          { follow: props.follow, look: props.look },
          props.mood,
        );
    renderer.start();
    return () => renderer.destroy();
  }, [props.follow, props.mood, props.look, props.portrait]);

  return (
    <canvas
      ref={ref}
      role="img"
      aria-label={props.label ?? "Lore companion"}
      className={`block ${props.className ?? ""}`}
    />
  );
};

export default LoreFairy;
