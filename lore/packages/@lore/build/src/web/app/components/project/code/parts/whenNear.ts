/**
 * Marks the element a Code page scrolls in, for `whenNear`.
 */
export const CODE_SCROLLER = { "data-code-scroller": "" };

/**
 * Calls back when `node` comes within `margin` pixels of being seen, in the
 * region it scrolls in: a margin is only heard by the region itself, so an
 * observer on the window would wait for the element to be in view.
 */
export const whenNear = (
  node: Element,
  margin: number,
  onNear: () => void,
): (() => void) => {
  const observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((it) => it.isIntersecting)) onNear();
    },
    {
      root: node.closest("[data-code-scroller]"),
      rootMargin: `${margin}px 0px`,
    },
  );
  observer.observe(node);
  return () => observer.disconnect();
};
