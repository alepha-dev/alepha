import { IconWind, IconWindOff } from "@tabler/icons-react";
import { type Ref, useEffect, useRef, useState } from "react";

import {
  BlogWind,
  LEAF_PATH,
  LEAVES,
  leafTransform,
  STEM_PATH,
} from "./blogWind.ts";

export interface BlogSproutProps {
  /** Where the stem meets the ground, in the 960x600 picture's pixels. */
  x: number;
  y: number;
  /** The leaves are gone, torn off by the wind. */
  bare?: boolean;
  /** Counts the times the leaves grew back: a new one draws fresh leaves, which unfold again. */
  generation?: number;
  ref?: Ref<SVGSVGElement>;
}

/** How long the wind blows before it tears the leaves off. */
const WIND_STRIPS_AFTER_MS = 10_000;

/** How long after the wind stops the leaves grow back. */
const CALM_REGROWS_AFTER_MS = 5_000;

/**
 * A seedling drawn over a picture: the stem grows out of the ground, its
 * leaves unfold, then it sways. Laid over the picture with the same 960x600
 * frame, so `x` and `y` are read straight off the image.
 *
 * In the wind, `BlogWind` moves the stem and the leaves in place.
 */
const BlogSprout = (props: BlogSproutProps) => {
  const generation = props.generation ?? 0;
  const classes = ["eco-sprout"];
  if (props.bare) classes.push("is-bare");
  if (generation > 0) classes.push("is-regrown");

  return (
    <svg
      ref={props.ref}
      className={classes.join(" ")}
      viewBox="0 0 960 600"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="eco-sprout-leaf" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#5fae3c" />
          <stop offset="1" stopColor="#a6e872" />
        </linearGradient>
      </defs>
      <g transform={`translate(${props.x} ${props.y})`}>
        <g className="eco-sprout-plant">
          <path className="eco-sprout-stem" d={STEM_PATH} pathLength={1} />
          <g key={generation}>
            {LEAVES.map((leaf) => (
              <g
                key={leaf.kind}
                className="eco-sprout-leafpos"
                transform={leafTransform(leaf)}
              >
                <path
                  className={`eco-sprout-leaf is-${leaf.kind}`}
                  d={LEAF_PATH}
                />
              </g>
            ))}
          </g>
        </g>
      </g>
    </svg>
  );
};

export interface BlogSproutFigureProps {
  src: string;
  alt: string;
  sprout: { x: number; y: number };
}

/**
 * A picture with a seedling growing out of it, and a button to start the
 * wind. Ten seconds of wind tear the leaves off; five seconds of calm grow
 * them back.
 */
export const BlogSproutFigure = (props: BlogSproutFigureProps) => {
  const [wind, setWind] = useState(false);
  const [bare, setBare] = useState(false);
  const [generation, setGeneration] = useState(0);

  const svg = useRef<SVGSVGElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const air = useRef<BlogWind>(null);
  const { x, y } = props.sprout;

  useEffect(() => {
    if (wind && !bare) {
      const timer = setTimeout(() => setBare(true), WIND_STRIPS_AFTER_MS);
      return () => clearTimeout(timer);
    }
    if (!wind && bare) {
      const timer = setTimeout(() => {
        setBare(false);
        setGeneration((n) => n + 1);
      }, CALM_REGROWS_AFTER_MS);
      return () => clearTimeout(timer);
    }
  }, [wind, bare]);

  // The wind is made on its first start, and never for a reader who asked
  // for no motion: for them the leaves just go, then come back.
  useEffect(() => {
    if (!air.current) {
      const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (!wind || still || !svg.current || !canvas.current) return;
      air.current = new BlogWind({
        svg: svg.current,
        canvas: canvas.current,
        origin: { x, y },
      });
    }
    air.current.update({ wind, bare, generation });
  }, [wind, bare, generation, x, y]);

  useEffect(() => () => air.current?.dispose(), []);

  return (
    <div className="eco-blog-image-wind">
      <figure className="eco-blog-image">
        <img src={props.src} alt={props.alt} width={960} height={600} />
        <BlogSprout ref={svg} x={x} y={y} bare={bare} generation={generation} />
        <canvas ref={canvas} className="eco-sprout-air" aria-hidden="true" />
      </figure>
      <button
        type="button"
        className="eco-sprout-wind-toggle"
        aria-pressed={wind}
        aria-label={wind ? "Stop the wind" : "Start the wind"}
        onClick={() => setWind((on) => !on)}
      >
        {wind ? (
          <IconWindOff size={18} stroke={1.75} />
        ) : (
          <IconWind size={18} stroke={1.75} />
        )}
      </button>
    </div>
  );
};

export default BlogSprout;
