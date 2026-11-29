import { type RefObject, useEffect, useRef } from "react";

import type {
  EmblemRenderer,
  EmblemRendererOptions,
} from "./EmblemRenderer.ts";

/**
 * Mounts an emblem renderer on a `<canvas>` once it is in the page, and
 * tears it down with the component. Nothing runs on the server, nor in a
 * browser without the observers the renderer relies on.
 */
export const useEmblemCanvas = (
  create: (
    canvas: HTMLCanvasElement,
    options: EmblemRendererOptions,
  ) => EmblemRenderer,
  options: EmblemRendererOptions,
): RefObject<HTMLCanvasElement | null> => {
  const ref = useRef<HTMLCanvasElement>(null);
  const follow = options.follow;

  // `create` is a module-level factory, stable across renders.
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    if (
      typeof CanvasRenderingContext2D === "undefined" ||
      typeof ResizeObserver === "undefined" ||
      typeof IntersectionObserver === "undefined"
    ) {
      return;
    }
    const renderer = create(canvas, { follow });
    renderer.start();
    return () => renderer.destroy();
  }, [follow]);

  return ref;
};
