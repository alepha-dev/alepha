import { type ReactNode, useLayoutEffect, useRef, useState } from "react";

import { cn } from "../core/utils.ts";

export interface FormGridProps {
  children?: ReactNode;
  /**
   * The grid's columns, and anything else its box needs.
   */
  className?: string;
  /**
   * Keep the columns `className` gives, however narrow the grid is: for the
   * columns a caller of the form chose itself.
   */
  keepColumns?: boolean;
}

/**
 * Below this many pixels of its own, a grid stacks its fields. Around it, a
 * third of a row stops holding a select's value beside its clear button and
 * chevron. The smallest dialog and sheet of the kit leave a form 352px, and
 * 290px to a list item inside it, so all of theirs keep their rows.
 */
const NARROW_PX = 280;

/**
 * The grid the fields of a form, a nested object or a list item sit in.
 *
 * Its columns come from `sm:` classes, which ask how wide the WINDOW is. This
 * adds the other half: a grid narrower than {@link NARROW_PX}, in a column
 * between a sidebar and an aside, draws one field per row however wide the
 * window is.
 *
 * ⚠️ Measured, not a container query: `container-type: inline-size` zeroes the
 * intrinsic width of what carries it, so a form inside a shrink-to-fit parent
 * (a `shrink-0` flex item) would collapse to nothing. The first measure is
 * taken before the browser paints, so a form drawn in the browser never shows
 * its squeezed rows first; the observer follows every later change.
 */
export const FormGrid = (props: FormGridProps) => {
  const ref = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = (width: number | undefined) => {
      // Zero is a grid that is not drawn (a hidden tab), not a narrow one.
      if (width && width > 0) setNarrow(width < NARROW_PX);
    };
    const style = getComputedStyle(element);
    measure(
      element.clientWidth -
        (Number.parseFloat(style.paddingLeft) || 0) -
        (Number.parseFloat(style.paddingRight) || 0),
    );
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) =>
      measure(entries.at(-1)?.contentRect.width),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={ref}
      data-slot="form-grid"
      data-narrow={narrow || undefined}
      className={cn(
        "grid gap-3",
        props.className,
        !props.keepColumns &&
          "data-narrow:grid-cols-1 data-narrow:*:col-span-full",
      )}
    >
      {props.children}
    </div>
  );
};
