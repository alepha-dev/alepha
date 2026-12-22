/**
 * The look Home's rows share. The rule under a row and its hover are
 * horizontal gradients (clear at the ends, full from 25% to 75%), drawn by the
 * row's own `::after` and `::before`; the hover fades in by opacity, since a
 * gradient cannot transition, and `isolate` keeps it above the page and under
 * the content.
 */
export const HOME_ROW_CLASS =
  "relative isolate before:pointer-events-none before:absolute before:inset-0 before:-z-10 before:bg-[linear-gradient(to_right,transparent,var(--hover)_25%,var(--hover)_75%,transparent)] before:opacity-0 before:transition-opacity after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:h-px after:bg-[linear-gradient(to_right,transparent,var(--border)_25%,var(--border)_75%,transparent)] last:after:hidden hover:before:opacity-100 active:before:opacity-100";
