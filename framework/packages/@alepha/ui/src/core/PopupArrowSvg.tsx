import { cn } from "./utils.ts";

export interface PopupArrowSvgProps {
  className?: string;
}

/**
 * Caret SVG rendered inside Base UI `Arrow` primitives for `HoverCard`,
 * `Popover` and `DropdownMenuContent` (#Q5617, #Q6806): fills with
 * `bg-popover` (`fill-popover`), extends 2 px into the popup to cover the
 * seam cleanly, and traces the outer contour with `fill-foreground/20`.
 *
 * Twice the popup's `ring-foreground/10`: the popup's edge also has its
 * shadow, which the caret has not, so a contour at the ring's 10 % read as
 * no border at all, on a popup opened upward most (its shadowed side).
 */
export const PopupArrowSvg = (props: PopupArrowSvgProps) => {
  return (
    <svg
      width="20"
      height="10"
      viewBox="0 0 20 10"
      fill="none"
      aria-hidden="true"
      className={cn("block", props.className)}
    >
      <path
        d="M9.66437 2.60207L4.80758 6.97318C4.07308 7.63423 3.11989 8 2.13172 8H0V10H20V8H18.5349C17.5468 8 16.5936 7.63423 15.8591 6.97318L11.0023 2.60207C10.622 2.2598 10.0447 2.25979 9.66437 2.60207Z"
        className="fill-popover"
      />
      <path
        d="M8.99542 1.85876C9.75604 1.17425 10.9106 1.17422 11.6713 1.85878L16.5281 6.22989C17.0789 6.72568 17.7938 7.00001 18.5349 7.00001L15.89 7L11.0023 2.60207C10.622 2.2598 10.0447 2.25979 9.66437 2.60207L4.77734 7L2.13171 7.00001C2.87284 7.00001 3.58774 6.72568 4.13861 6.22989L8.99542 1.85876Z"
        className="fill-foreground/20"
      />
    </svg>
  );
};

/**
 * Shared positioning classes for Base UI `PreviewCard.Arrow` and
 * `Popover.Arrow` (#Q5617).
 *
 * Intentionally avoids hardcoded `top-1/2!` / `left-1/2!` overrides so Base
 * UI's Floating UI arrow middleware positions the caret dynamically across all
 * 12 `side` × `align` placements and collision flips.
 */
export const POPUP_ARROW_CLASS =
  "pointer-events-none flex data-[side=bottom]:-top-2 data-[side=top]:-bottom-2 data-[side=top]:rotate-180 data-[side=left]:right-[-13px] data-[side=left]:rotate-90 data-[side=right]:left-[-13px] data-[side=right]:-rotate-90 data-[side=inline-start]:-end-[13px] data-[side=inline-start]:rotate-90 rtl:data-[side=inline-start]:-rotate-90 data-[side=inline-end]:-start-[13px] data-[side=inline-end]:-rotate-90 rtl:data-[side=inline-end]:rotate-90";
