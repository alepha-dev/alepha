import LorePenMark from "./LorePenMark.tsx";

/**
 * A line of ink drawn again and again: before the first word.
 */
const LoreInkLine = () => (
  <span
    aria-hidden="true"
    data-testid="lore-ink"
    className="relative block h-5 w-[110px]"
  >
    <svg
      viewBox="0 0 100 20"
      className="absolute bottom-0 left-0 h-5 w-[100px]"
    >
      <path
        d="M2 14c4-8 7-8 8-2s4 5 7-1 6-6 7 0 4 5 7-1 6-5 7 1 4 4 7-1 6-5 7 0 4 5 7-1 6-6 7 0 4 4 7 0 6-4 9-2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        pathLength={120}
        className="lore-ink text-primary/60"
      />
    </svg>
    <span className="lore-ink-pen absolute bottom-[5px] left-0.5">
      <span className="lore-pen-write block">
        <LorePenMark />
      </span>
    </span>
  </span>
);

export default LoreInkLine;
