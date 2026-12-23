import { type RefObject, useLayoutEffect, useState } from "react";

/**
 * The width of an element, followed as it changes. `fallback` until it is
 * laid out, on the server included.
 */
export const useElementWidth = (
  ref: RefObject<HTMLElement | null>,
  fallback: number,
): number => {
  const [width, setWidth] = useState(fallback);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => setWidth(element.clientWidth || fallback);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, fallback]);
  return width;
};
