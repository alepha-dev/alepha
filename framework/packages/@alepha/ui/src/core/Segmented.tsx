import * as React from "react";

import { inlineArrowKey } from "./inlineArrowKey.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "./Tooltip.tsx";
import { cn } from "./utils.ts";

export interface SegmentedOption {
  value: string;
  label: React.ReactNode;
  /**
   * Optional leading icon, rendered before `label`.
   *
   * When every option carries an `icon` and the available space is too narrow
   * for the full labels, `Segmented` automatically collapses to icon-only mode
   * (keeping each segment's accessible name and hover tooltip) and expands
   * back once room returns.
   */
  icon?: React.ReactNode;
  /**
   * A trailing count, rendered after the label.
   *
   * A field rather than something the caller folds into `label`, because the
   * colour has to follow the segment's state and only this component knows
   * it. A count written into the label carries its own class, usually
   * `text-muted-foreground`, which is right on the three inactive segments
   * and nearly invisible on the active one, where the thumb paints
   * `bg-primary` underneath it.
   */
  count?: React.ReactNode;
  disabled?: boolean;
  /**
   * The segment's accessible name and hover tooltip, for a segment whose
   * `label` is an icon alone: without it an icon segment names nothing.
   */
  title?: string;
  /**
   * The segment's accessible name and a tooltip, drawn as an icon button's
   * (`Tooltip`) rather than the browser's native one: for an icon-only
   * segment in a toolbar beside icon buttons that carry theirs. Takes the
   * place of `title`.
   */
  tooltip?: string;
  /**
   * Where the segment leads. When EVERY option carries one, the control is a
   * set of links rather than a radio group: each segment renders as an
   * `<a href>` marked `aria-current="page"` while active, so a middle click,
   * a Ctrl/Cmd click or "Open link in new tab" opens it in a new tab.
   *
   * A plain click on an inactive segment still goes through `onChange`, which
   * navigates in place (the browser's own navigation is prevented); without
   * an `onChange`, the browser follows the link. A plain click on the active
   * segment does nothing. Each link is its own Tab stop and the arrow keys do
   * not move between them, as in any navigation. The control is then a
   * `group` rather than a `radiogroup`, still named by its `aria-label`.
   */
  href?: string;
}

export interface SegmentedProps extends Omit<
  React.HTMLAttributes<HTMLDivElement>,
  "onChange"
> {
  /**
   * Selectable options. Each one renders as a segment.
   */
  options: SegmentedOption[];
  /**
   * Controlled value. Pair with `onChange` for full control.
   */
  value?: string;
  /**
   * Initial value when uncontrolled.
   */
  defaultValue?: string;
  /**
   * Called when the active segment changes.
   */
  onChange?: (value: string) => void;
  /**
   * Visual size: `xs`, `sm`, `md` (default), `lg`, or `xl`.
   */
  size?: "xs" | "sm" | "md" | "lg" | "xl";
  /**
   * The box behind the segments. `subtle` (the default) is the card's
   * white in light, and in dark a translucent muted wash that lets the
   * surface show through; `solid` is the page's
   * own background, the fill of an input or an outlined button, for a
   * control sitting in a toolbar beside them; `ghost` draws no border,
   * track colour or padding, letting an outer container act as the frame.
   */
  variant?: "subtle" | "solid" | "ghost";
  /**
   * Active thumb treatment. `primary` (the default) paints the thumb in
   * `bg-primary` with `text-primary-foreground`; `neutral` paints a grey
   * `bg-muted` thumb with a hairline ring, `text-foreground` on the active
   * label and `text-primary-text` on option counts.
   */
  tone?: "primary" | "neutral";
  /**
   * Fill the available width, the segments sharing it equally. Off by
   * default: the control is as wide as its labels, even as the child of a
   * flex column, whose default `align-items: stretch` used to widen it to
   * the whole column without anyone asking.
   */
  fullWidth?: boolean;
  /**
   * Disable all segments.
   */
  disabled?: boolean;
  /**
   * Render 1px separators between inactive segments. Defaults to `true`.
   */
  dividers?: boolean;
  /**
   * Optional form name (used when rendered inside a form).
   */
  name?: string;
}

// Outer-box height + text per size, picked so the control lines up
// pixel-for-pixel with a `<Button>` of the same size token (xs h-6, sm h-7,
// md=Button-default h-8, lg h-9). The box owns the height (border-box, so the
// `p-0.5` + 1px border are included) and the segments stretch to fill it.
const sizeClass: Record<NonNullable<SegmentedProps["size"]>, string> = {
  xs: "h-6 text-xs",
  sm: "h-7 text-[0.8rem]",
  md: "h-8 text-sm",
  lg: "h-9 text-sm",
  xl: "h-11 text-base",
};

// Horizontal padding per size, applied to each segment (height comes from the
// stretched box, not the segment).
const itemPadClass: Record<NonNullable<SegmentedProps["size"]>, string> = {
  xs: "px-2",
  sm: "px-2.5",
  md: "px-3",
  lg: "px-4",
  xl: "px-5",
};

// Horizontal padding when collapsed to icon-only mode, keeping each segment
// close to a square icon button.
const compactItemPadClass: Record<
  NonNullable<SegmentedProps["size"]>,
  string
> = {
  xs: "px-1.5",
  sm: "px-2",
  md: "px-2",
  lg: "px-2.5",
  xl: "px-3",
};

const nodeText = (node: React.ReactNode): string | undefined => {
  if (typeof node === "string") {
    const trimmed = node.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    const joined = node.map(nodeText).filter(Boolean).join(" ");
    return joined || undefined;
  }
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return nodeText(node.props.children);
  }
  return undefined;
};

const parsePixelValue = (value: string): number => {
  if (!value || !value.endsWith("px")) return 0;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
};

const getFlexRowParent = (container: HTMLDivElement): HTMLElement | null => {
  const parent = container.parentElement;
  if (!parent) return null;
  const parentStyle = getComputedStyle(parent);
  const isFlexRow =
    (parentStyle.display === "flex" || parentStyle.display === "inline-flex") &&
    (parentStyle.flexDirection === "row" ||
      parentStyle.flexDirection === "row-reverse");
  if (!isFlexRow || parentStyle.flexWrap !== "nowrap") {
    return null;
  }
  return parent;
};

/**
 * Returns the width available to `container`, or `null` when detached/hidden
 * (or unlaid-out, as in jsdom). Returning `null` separately from `0` ensures a
 * flex row whose fixed siblings consume all horizontal space (`0` available)
 * still collapses instead of being mistaken for a hidden node.
 */
const getAvailableWidth = (
  container: HTMLDivElement,
  fullWidth: boolean,
): number | null => {
  if (fullWidth) {
    return container.offsetWidth > 0 ? container.offsetWidth : null;
  }
  const parent = container.parentElement;
  if (!parent) return null;

  const parentStyle = getComputedStyle(parent);
  const padX =
    (Number.parseFloat(parentStyle.paddingLeft) || 0) +
    (Number.parseFloat(parentStyle.paddingRight) || 0);
  const parentContentWidth = parent.clientWidth - padX;
  if (parentContentWidth <= 0) return null;

  if (!getFlexRowParent(container)) {
    return parentContentWidth;
  }

  // In a single-line flex row, subtract fixed in-flow siblings and gaps.
  // Siblings with `flex-grow > 0` (e.g. a `flex-1` spacer or truncating title)
  // absorb whatever space `Segmented` frees when it collapses, so subtracting
  // their stretched `offsetWidth` would trap the control in compact mode; use
  // their explicit pixel floor (`min-width` / `flex-basis`) instead.
  const gap = Number.parseFloat(parentStyle.columnGap) || 0;
  let siblingsWidth = 0;
  let siblingCount = 0;
  for (const child of Array.from(parent.children)) {
    if (child === container) continue;
    const style = getComputedStyle(child);
    if (
      style.display === "none" ||
      style.position === "absolute" ||
      style.position === "fixed"
    ) {
      continue;
    }
    const flexGrow = Number.parseFloat(style.flexGrow) || 0;
    if (flexGrow > 0) {
      siblingsWidth += Math.max(
        parsePixelValue(style.minWidth),
        parsePixelValue(style.flexBasis),
      );
    } else if (child instanceof HTMLElement) {
      siblingsWidth += child.offsetWidth;
    } else {
      siblingsWidth += Math.ceil(child.getBoundingClientRect().width);
    }
    siblingCount++;
  }

  return Math.max(0, parentContentWidth - siblingsWidth - gap * siblingCount);
};

interface ThumbRect {
  left: number;
  top: number;
  width: number;
  height: number;
  /**
   * The segment this rect was measured for.
   */
  index: number;
  /**
   * Whether the control was in icon-only mode when this rect was measured.
   * Switching between expanded and compact snaps rather than slides.
   */
  compact: boolean;
  /**
   * Whether reaching this rect should SLIDE. Only a change of segment does:
   * a re-measure of the same segment (a resize, a popup settling its open
   * animation, a compact mode switch, the first paint) snaps, or the thumb
   * glides in from wherever the previous measurement put it every time the
   * control appears.
   */
  slide: boolean;
}

export const Segmented = (props: SegmentedProps) => {
  const {
    options,
    value: controlled,
    defaultValue,
    onChange,
    size = "md",
    variant = "subtle",
    tone = "primary",
    fullWidth,
    disabled,
    dividers = true,
    name,
    className,
    ...rest
  } = props;

  const [uncontrolled, setUncontrolled] = React.useState<string | undefined>(
    defaultValue,
  );
  const value = controlled !== undefined ? controlled : uncontrolled;

  const canCollapse =
    options.length > 0 &&
    options.every((opt) => opt.icon !== undefined && opt.icon !== null);
  const [collapsed, setCollapsed] = React.useState(false);
  const compact = canCollapse && collapsed;

  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const itemRefs = React.useRef<Array<HTMLElement | null>>([]);
  const contentRefs = React.useRef<Array<HTMLSpanElement | null>>([]);
  const fullWidthRef = React.useRef<number | null>(null);
  const measuredKeyRef = React.useRef<string | null>(null);
  const compactRef = React.useRef(compact);
  const [thumb, setThumb] = React.useState<ThumbRect | null>(null);

  const activeIndex = options.findIndex((opt) => opt.value === value);
  const links =
    options.length > 0 && options.every((opt) => opt.href !== undefined);

  const contentKey = `${size}:${variant}:${Boolean(fullWidth)}:${options
    .map((opt) =>
      [
        opt.value,
        nodeText(opt.label) ?? "node",
        opt.count !== undefined && opt.count !== null
          ? (nodeText(opt.count) ?? "node")
          : "",
      ].join("\u001f"),
    )
    .join("\u001e")}`;

  const measureNaturalFullWidth = React.useCallback(
    (container: HTMLDivElement): number => {
      const offsetWidth = container.offsetWidth;
      const borders = Math.max(0, offsetWidth - container.clientWidth);

      if (!fullWidth) {
        // When not `fullWidth`, the root is `w-fit` and segments are `shrink-0`,
        // so `offsetWidth` / `scrollWidth + borders` is the natural layout width
        // without CSS-transform or IEEE-754 scale-roundtrip distortion.
        return Math.max(offsetWidth, container.scrollWidth + borders);
      }

      const containerRect = container.getBoundingClientRect();
      const scale =
        offsetWidth > 0 && containerRect.width > 0
          ? containerRect.width / offsetWidth
          : 1;

      // In `fullWidth` mode segments stretch (`flex-1`), so sum each segment's
      // intrinsic inner content span + horizontal padding + root padding/border.
      const containerStyle = getComputedStyle(container);
      const containerPadX =
        (Number.parseFloat(containerStyle.paddingLeft) || 0) +
        (Number.parseFloat(containerStyle.paddingRight) || 0);
      let itemsWidth = 0;
      let measuredItems = 0;
      for (let i = 0; i < options.length; i++) {
        const btn = itemRefs.current[i];
        const inner = contentRefs.current[i];
        if (!btn || !inner) continue;
        const innerWidth = inner.getBoundingClientRect().width / scale;
        if (innerWidth <= 0) continue;
        const btnStyle = getComputedStyle(btn);
        const btnPadX =
          (Number.parseFloat(btnStyle.paddingLeft) || 0) +
          (Number.parseFloat(btnStyle.paddingRight) || 0);
        itemsWidth += innerWidth + btnPadX;
        measuredItems++;
      }
      if (measuredItems === options.length && itemsWidth > 0) {
        return Math.ceil(itemsWidth + containerPadX + borders);
      }
      return Math.max(offsetWidth, container.scrollWidth + borders);
    },
    [fullWidth, options.length],
  );

  const evaluateCompact = React.useCallback(() => {
    if (!canCollapse) {
      fullWidthRef.current = null;
      measuredKeyRef.current = null;
      if (compactRef.current) setCollapsed(false);
      return;
    }

    const container = containerRef.current;
    if (!container) return;

    const availableWidth = getAvailableWidth(container, Boolean(fullWidth));
    if (availableWidth === null) return;

    if (measuredKeyRef.current !== contentKey) {
      fullWidthRef.current = null;
      if (compactRef.current) {
        setCollapsed(false);
        return;
      }
    }

    if (!compactRef.current) {
      const naturalWidth = measureNaturalFullWidth(container);
      if (naturalWidth <= 0) return;
      fullWidthRef.current = naturalWidth;
      measuredKeyRef.current = contentKey;
    }

    const neededWidth = fullWidthRef.current;
    if (neededWidth === null) return;

    // 2px hysteresis on expansion avoids sub-pixel rounding flip-flops right
    // at the threshold.
    const nextCollapsed = compactRef.current
      ? availableWidth < neededWidth + 2
      : availableWidth < neededWidth;

    if (nextCollapsed !== compactRef.current) {
      setCollapsed(nextCollapsed);
    }
  }, [canCollapse, contentKey, fullWidth, measureNaturalFullWidth]);

  const measureThumb = React.useCallback(() => {
    if (activeIndex < 0) {
      setThumb(null);
      return;
    }
    const el = itemRefs.current[activeIndex];
    const container = containerRef.current;
    if (!el || !container) return;
    const elRect = el.getBoundingClientRect();
    const parentRect = container.getBoundingClientRect();
    // ⚠️ Subtract the container's border, or it is counted twice and the thumb
    // sits one border-width down and to the right of the segment it covers.
    //
    // `getBoundingClientRect()` measures the BORDER box, so this delta includes
    // the border. The thumb is `position: absolute`, whose containing block is
    // the padding box, an origin that already starts inside that same border.
    // Applying a border-box delta from a padding-box origin adds it a second
    // time.
    //
    // At the default 1px border it is a 1px drift on both axes, which reads as
    // the active surface being off-centre: 4px of gap above it and 2px below.
    // Visible, and easy to misdiagnose as missing padding, but padding cannot
    // be the fix, because the drift is equal on the horizontal axis where the
    // box is not symmetric to begin with.
    const parentStyle = getComputedStyle(container);
    const borderLeft = Number.parseFloat(parentStyle.borderLeftWidth) || 0;
    const borderTop = Number.parseFloat(parentStyle.borderTopWidth) || 0;
    // ⚠️ Undo any transform an ANCESTOR is applying while this measures.
    //
    // `getBoundingClientRect()` answers in on-screen pixels, after transforms;
    // the thumb is positioned in layout pixels, before them. Mounted inside a
    // popup that opens with `zoom-in-95`, the first measurement lands while
    // the popup is still at 95%: every offset and width comes back 5% short,
    // and the thumb stays that way, because the transform settling changes no
    // layout and so never wakes the ResizeObserver below. Seen as the "is
    // not" pill of a filter's operator switch sitting 5px left of its label
    // and 5px too narrow, on every reopen.
    //
    // `offsetWidth` is a layout measure of the same border box, so the ratio
    // is exactly the scale in force. Guarded for a detached or hidden node,
    // where both are zero.
    const scale =
      container.offsetWidth > 0 ? parentRect.width / container.offsetWidth : 1;
    // Physical on purpose: the thumb is placed from measured rects, which are
    // the same in either reading direction.
    setThumb((previous) => ({
      left: (elRect.left - parentRect.left) / scale - borderLeft,
      top: (elRect.top - parentRect.top) / scale - borderTop,
      width: elRect.width / scale,
      height: elRect.height / scale,
      index: activeIndex,
      compact: compactRef.current,
      slide:
        previous !== null &&
        previous.index !== activeIndex &&
        previous.compact === compactRef.current,
    }));
  }, [activeIndex]);

  React.useLayoutEffect(() => {
    compactRef.current = compact;
    // Measures the DOM after it has been committed: there is nothing to
    // derive during render, the geometry does not exist yet.
    evaluateCompact();
    // oxlint-disable-next-line react/set-state-in-effect -- measures committed DOM, nothing to derive during render
    measureThumb();
  }, [evaluateCompact, measureThumb, compact, contentKey]);

  React.useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const observer = new ResizeObserver(() => {
      evaluateCompact();
      measureThumb();
    });
    observer.observe(container);
    if (canCollapse && container.parentElement) {
      observer.observe(container.parentElement);
      const flexParent = getFlexRowParent(container);
      if (flexParent) {
        for (const child of Array.from(flexParent.children)) {
          if (child === container) continue;
          const style = getComputedStyle(child);
          if ((Number.parseFloat(style.flexGrow) || 0) === 0) {
            observer.observe(child);
          }
        }
      }
    }
    return () => observer.disconnect();
  }, [canCollapse, evaluateCompact, measureThumb]);

  // One Tab stop per group (WAI-ARIA radio group): the checked option, or
  // the first enabled one when none is checked. The arrow keys move inside.
  const tabStop =
    activeIndex >= 0 && !options[activeIndex]?.disabled
      ? activeIndex
      : options.findIndex((opt) => !opt.disabled);

  const handleSelect = (next: string) => {
    if (controlled === undefined) setUncontrolled(next);
    onChange?.(next);
  };

  /**
   * Arrow-key navigation, which `role="radiogroup"` promises and this did not
   * deliver: a radio group moves between its options with the arrow keys, and
   * moving the selection moves the focus with it. Home and End jump to the
   * ends, and the walk wraps.
   *
   * Disabled options are stepped OVER rather than landed on, so a group whose
   * neighbour is disabled still reaches the one past it. A group with nothing
   * enabled to move to leaves the selection alone rather than looping forever.
   */
  const moveSelection = (from: number, step: number) => {
    for (let i = 1; i <= options.length; i++) {
      const next =
        (from + step * i + options.length * options.length) % options.length;
      const opt = options[next];
      if (!opt || opt.disabled) continue;
      handleSelect(opt.value);
      itemRefs.current[next]?.focus();
      return;
    }
  };

  /**
   * A plain primary click on a link segment navigates through `onChange`
   * when there is one; a modified or middle click is the browser's, which
   * opens the link in a new tab or window.
   */
  const onLinkClick = (
    event: React.MouseEvent<HTMLAnchorElement>,
    opt: SegmentedOption,
    itemDisabled: boolean | undefined,
  ) => {
    if (
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    if (itemDisabled || opt.value === value) {
      event.preventDefault();
      return;
    }
    if (onChange) {
      event.preventDefault();
    }
    handleSelect(opt.value);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    const current = options.findIndex((o) => o.value === value);
    const from = current === -1 ? 0 : current;
    switch (inlineArrowKey(event)) {
      case "ArrowRight":
      case "ArrowDown":
        event.preventDefault();
        moveSelection(from, 1);
        return;
      case "ArrowLeft":
      case "ArrowUp":
        event.preventDefault();
        moveSelection(from, -1);
        return;
      case "Home":
        event.preventDefault();
        moveSelection(-1, 1);
        return;
      case "End":
        event.preventDefault();
        moveSelection(options.length, -1);
        return;
      default:
    }
  };

  return (
    <div
      ref={containerRef}
      // A set of links is a `group`, not a radio group: a role all the same,
      // so the `aria-label` a caller names the control with still lands.
      role={links ? "group" : "radiogroup"}
      aria-disabled={disabled || undefined}
      data-slot="segmented"
      data-compact={compact ? "" : undefined}
      data-variant={variant}
      data-tone={tone}
      className={cn(
        // `overflow-hidden`: the thumb is placed from measured, fractional
        // rects, and a sub-pixel of it past the box made a scroll container
        // around the control (a detail page's tab strip) show a scrollbar
        // for some selections only. Clipped here, nothing of it reaches the
        // ancestor, so the segments' focus ring is drawn inset below.
        "relative box-border inline-flex items-stretch overflow-hidden rounded-md",
        variant === "ghost"
          ? "border-0 bg-transparent p-0"
          : variant === "solid"
            ? "border-border bg-background border p-0.5"
            : "border-border bg-card dark:bg-muted/40 border p-0.5",
        // `w-fit` rather than nothing: a flex item with an `auto` width is
        // stretched by a column parent, so only an explicit width keeps the
        // control the size of its labels. No `max-w-full`: clamping the box to
        // a narrower parent prevents an `overflow-x-auto` ancestor from
        // scrolling and forces segments narrower than their content.
        fullWidth ? "flex w-full" : "w-fit",
        sizeClass[size],
        disabled && "opacity-50",
        className,
      )}
      {...rest}
    >
      {thumb && (
        <span
          aria-hidden
          data-slot="segmented-thumb"
          className={cn(
            "pointer-events-none absolute rounded-[calc(var(--radius)-2px)] shadow-sm",
            tone === "neutral"
              ? "bg-muted ring-foreground/8 ring-1 ring-inset"
              : "bg-primary",
            // Animate only `transform`: it's GPU-composited in both browsers.
            // Transitioning width/height forces a per-frame reflow + box-shadow
            // repaint on the main thread, which Firefox handles poorly (visible
            // jank); Chrome's fast-paths hide it. Width/height still update, but
            // instantly; for equal-width segments they never change anyway, so
            // only the slide animates.
            //
            // Only while `slide` is set - see `ThumbRect.slide`. This replaces
            // a flag switched on one frame after the first measurement, which
            // kept the first paint still and then animated EVERY later
            // re-measure, including the ones that only correct a position.
            thumb.slide && "transition-transform duration-200 ease-out",
          )}
          style={{
            transform: `translate(${thumb.left}px, ${thumb.top}px)`,
            width: thumb.width,
            height: thumb.height,
            top: 0,
            left: 0,
            willChange: "transform",
          }}
        />
      )}
      {options.map((opt, index) => {
        const active = opt.value === value;
        const itemDisabled = disabled || opt.disabled;
        const showDivider =
          dividers && index > 0 && !active && index - 1 !== activeIndex;
        const hasIcon = opt.icon !== undefined && opt.icon !== null;
        const hasLabel =
          opt.label !== undefined && opt.label !== null && opt.label !== "";
        const hasCount = opt.count !== undefined && opt.count !== null;

        const explicitName = opt.tooltip ?? opt.title;
        const labelText = nodeText(opt.label);
        const countText = hasCount ? nodeText(opt.count) : undefined;
        const compactBaseName = explicitName ?? labelText;
        const explicitAlreadyHasCount =
          explicitName !== undefined &&
          countText !== undefined &&
          explicitName.trim().endsWith(`(${countText})`);
        const appendCountToName =
          countText !== undefined &&
          compactBaseName !== undefined &&
          !explicitAlreadyHasCount;
        const compactAriaLabel =
          compactBaseName !== undefined
            ? appendCountToName
              ? `${compactBaseName} (${countText})`
              : compactBaseName
            : countText;
        const tooltipContent: React.ReactNode = compact ? (
          compactBaseName !== undefined ? (
            hasCount ? (
              countText !== undefined ? (
                appendCountToName ? (
                  `${compactBaseName} (${countText})`
                ) : (
                  compactBaseName
                )
              ) : (
                <>
                  {compactBaseName} ({opt.count})
                </>
              )
            ) : (
              compactBaseName
            )
          ) : hasLabel ? (
            hasCount ? (
              <>
                {opt.label} ({opt.count})
              </>
            ) : (
              opt.label
            )
          ) : (
            countText
          )
        ) : (
          opt.tooltip
        );

        const ariaLabel = compact ? compactAriaLabel : explicitName;
        const nativeTitle = compact || opt.tooltip ? undefined : opt.title;

        const itemClassName = cn(
          "relative z-10 inline-flex items-center justify-center rounded-[calc(var(--radius)-2px)] font-medium whitespace-nowrap",
          "transition-colors duration-150 ease-in-out",
          "focus-visible:ring-ring/50 focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset",
          compact ? compactItemPadClass[size] : itemPadClass[size],
          active
            ? tone === "neutral"
              ? "text-foreground"
              : "text-primary-foreground"
            : "text-muted-foreground hover:text-foreground",
          itemDisabled && "cursor-not-allowed opacity-50",
          fullWidth ? "flex-1" : "shrink-0",
          showDivider &&
            "before:bg-border before:absolute before:inset-y-1.5 before:start-0 before:w-px before:content-['']",
        );
        const itemContent = (
          <span
            ref={(el) => {
              contentRefs.current[index] = el;
            }}
            className="inline-flex items-center"
          >
            {hasIcon && (
              <span
                aria-hidden={compact || hasLabel ? true : undefined}
                className={cn(
                  "inline-flex shrink-0 items-center",
                  !compact && hasLabel && "me-1.5",
                )}
              >
                {opt.icon}
              </span>
            )}
            {!compact && opt.label}
            {!compact && hasCount && (
              <span
                data-slot="segmented-count"
                className={cn(
                  "ms-1.5 tabular-nums",
                  // Derived from the segment's own foreground rather than
                  // from the resting muted token, which is chosen for a
                  // different background. At FULL strength: white at `/70`
                  // over the Blueprint blue primary measured 3.2:1, under
                  // the 4.5 the Epics e2e holds it to, and at `/85` it is
                  // still 4.0. `font-normal` keeps it secondary to the label.
                  tone === "neutral"
                    ? "text-primary-text"
                    : active
                      ? "text-primary-foreground font-normal"
                      : "text-muted-foreground",
                )}
              >
                {opt.count}
              </span>
            )}
          </span>
        );
        const button = links ? (
          <a
            key={opt.value}
            ref={(el) => {
              itemRefs.current[index] = el;
            }}
            href={itemDisabled ? undefined : opt.href}
            // An `<a>` with no `href` is no link at all: the role keeps a
            // disabled segment announced as one, and disabled.
            role={itemDisabled ? "link" : undefined}
            aria-current={active ? "page" : undefined}
            aria-disabled={itemDisabled || undefined}
            data-state={active ? "active" : "inactive"}
            data-slot="segmented-item"
            aria-label={ariaLabel}
            title={nativeTitle}
            onClick={(event) => onLinkClick(event, opt, itemDisabled)}
            className={itemClassName}
          >
            {itemContent}
          </a>
        ) : (
          <button
            key={opt.value}
            ref={(el) => {
              itemRefs.current[index] = el;
            }}
            type="button"
            role="radio"
            aria-checked={active}
            tabIndex={index === tabStop ? 0 : -1}
            aria-disabled={itemDisabled || undefined}
            disabled={itemDisabled}
            data-state={active ? "active" : "inactive"}
            data-slot="segmented-item"
            aria-label={ariaLabel}
            title={nativeTitle}
            name={name}
            value={opt.value}
            onClick={() => !itemDisabled && handleSelect(opt.value)}
            onKeyDown={onKeyDown}
            className={itemClassName}
          >
            {itemContent}
          </button>
        );
        const hasTooltip =
          tooltipContent !== undefined &&
          tooltipContent !== null &&
          tooltipContent !== "";
        // Keep the `<Tooltip>` wrapper mounted whenever `canCollapse` is true
        // (using `disabled={!hasTooltip}` while expanded) so toggling compact
        // mode or updating counts never unmounts the `<button>` and drops
        // keyboard focus or in-flight pointer interactions.
        if (!canCollapse && !hasTooltip) {
          return button;
        }
        return (
          <Tooltip key={opt.value} disabled={!hasTooltip}>
            <TooltipTrigger render={button} />
            <TooltipContent>{tooltipContent}</TooltipContent>
          </Tooltip>
        );
      })}
    </div>
  );
};
