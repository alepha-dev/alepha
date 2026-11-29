export interface BlogSproutProps {
  /** Where the stem meets the ground, in the 960x600 picture's pixels. */
  x: number;
  y: number;
}

/** One leaf, its base at the origin, its tip 20px along x. */
const LEAF = "M0 0 Q 8 -8 20 0 Q 8 6 0 0 Z";

/**
 * A seedling drawn over a picture: the stem grows out of the ground, its
 * leaves unfold, then it sways. Laid over the picture with the same 960x600
 * frame, so `x` and `y` are read straight off the image.
 */
const BlogSprout = (props: BlogSproutProps) => (
  <svg
    className="eco-sprout"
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
        <path
          className="eco-sprout-stem"
          d="M0 0 C 0.6 -7 -0.6 -14 0 -21"
          pathLength={1}
        />
        <g transform="translate(0.5 -12) rotate(-12) scale(0.72)">
          <path className="eco-sprout-leaf is-small" d={LEAF} />
        </g>
        <g transform="translate(0 -20) rotate(-138) scale(1.15)">
          <path className="eco-sprout-leaf is-left" d={LEAF} />
        </g>
        <g transform="translate(0 -21) rotate(-44) scale(1.25)">
          <path className="eco-sprout-leaf is-right" d={LEAF} />
        </g>
      </g>
    </g>
  </svg>
);

export default BlogSprout;
