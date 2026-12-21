import { cn } from "@alepha/ui";
import type { CSSProperties } from "react";

import {
  type BotSprite as Sprite,
  BotSprites,
} from "../../../../schemas/BotSprites.ts";

export interface BotSpriteProps {
  /**
   * The sprite's name: a built-in's (`lore`, `runner`, ...) or a gallery one's
   * (`inky`). An unknown name draws the gallery's first.
   */
  sprite?: string;
  /**
   * Its side in pixels; leave it out to size it with `className`.
   */
  size?: number;
  className?: string;
}

/**
 * A bot's pixel sprite (#Q5811): an 8x8 creature on a tinted rounded tile,
 * drawn for every bot, the built-ins included. Decoration beside the name
 * the row prints, so it is hidden from assistive technology.
 */
const BotSprite = (props: BotSpriteProps) => {
  const sprite = BotSprites.of(props.sprite);
  const acc = sprite.acc ?? sprite.hue + 40;
  const style = {
    "--bot-sprite-body-l": `hsl(${sprite.hue} 65% 55%)`,
    "--bot-sprite-body-d": `hsl(${sprite.hue} 65% 60%)`,
    "--bot-sprite-accent-l": `hsl(${acc} 90% 60%)`,
    "--bot-sprite-accent-d": `hsl(${acc} 90% 68%)`,
    "--bot-sprite-tile-l": `hsl(${sprite.hue} 35% 94%)`,
    "--bot-sprite-tile-d": `hsl(${sprite.hue} 35% 16%)`,
  } as CSSProperties;
  return (
    <svg
      viewBox="0 0 64 64"
      aria-hidden="true"
      focusable="false"
      shapeRendering="crispEdges"
      width={props.size}
      height={props.size}
      style={style}
      data-testid="bot-sprite"
      data-sprite={props.sprite}
      className={cn(
        "shrink-0",
        "[--bot-sprite-accent:var(--bot-sprite-accent-l)] [--bot-sprite-body:var(--bot-sprite-body-l)] [--bot-sprite-ink:#18181d] [--bot-sprite-tile:var(--bot-sprite-tile-l)]",
        "dark:[--bot-sprite-accent:var(--bot-sprite-accent-d)] dark:[--bot-sprite-body:var(--bot-sprite-body-d)] dark:[--bot-sprite-ink:#101015] dark:[--bot-sprite-tile:var(--bot-sprite-tile-d)]",
        props.className,
      )}
    >
      <rect
        width="64"
        height="64"
        rx="14"
        style={{ fill: "var(--bot-sprite-tile)" }}
      />
      {pixels(sprite).map((it) => (
        <rect
          key={`${it.x}-${it.y}`}
          x={8 + 6 * it.x}
          y={8 + 6 * it.y}
          width="6"
          height="6"
          style={{ fill: FILLS[it.code] }}
        />
      ))}
    </svg>
  );
};

/**
 * The fill of each code: `1` body, `2` ink, `3` accent, `4` white. Each is a
 * CSS variable the `svg` sets for light and for dark, so one drawing serves
 * both themes.
 */
const FILLS: Record<string, string> = {
  "1": "var(--bot-sprite-body)",
  "2": "var(--bot-sprite-ink)",
  "3": "var(--bot-sprite-accent)",
  "4": "#f4f4f8",
};

/**
 * Every pixel of a sprite, rows of 4 mirrored into 8.
 */
const pixels = (
  sprite: Sprite,
): Array<{ x: number; y: number; code: string }> =>
  sprite.rows.flatMap((row, y) => {
    // Sprite rows are ASCII codes: one character is one pixel.
    const codes = row.split("");
    const full = codes.length === 4 ? [...codes, ...codes.toReversed()] : codes;
    return full.flatMap((code, x) =>
      code === "." || !FILLS[code] ? [] : [{ x, y, code }],
    );
  });

export default BotSprite;
