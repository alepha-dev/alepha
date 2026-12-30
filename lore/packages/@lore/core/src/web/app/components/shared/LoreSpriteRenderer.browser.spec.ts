import { afterEach, beforeEach, describe, it, vi } from "vitest";

import { LoreSpriteLensRenderer } from "./LoreSpriteLensRenderer.ts";
import { LoreSpriteMoods } from "./LoreSpriteMoods.ts";
import { LoreSpritePortraitRenderer } from "./LoreSpritePortraitRenderer.ts";
import type { LoreSpriteRenderer } from "./LoreSpriteRenderer.ts";

/**
 * The companion's canvas is sized from its layout box, so an ancestor's
 * transform does not change its resolution (#Q4659). The chat going full
 * screen mounts it inside a surface that starts at `scale(0.4)` and grows to
 * none: measured with `getBoundingClientRect()`, it kept the shrunken size
 * once the morph ended, and the browser upscaled it into a blur.
 *
 * jsdom lays nothing out, so the spec gives the canvas the two boxes a
 * browser would: its layout box (`clientWidth`), which a transform never
 * changes, and its visual box (`getBoundingClientRect`), which follows the
 * scale.
 */
describe("LoreSpriteRenderer resolution", () => {
  const resized: Array<() => void> = [];
  let renderer: LoreSpriteRenderer | undefined;

  beforeEach(() => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({ matches: false })),
    );
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn(() => 1),
    );
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    vi.stubGlobal(
      "ResizeObserver",
      class {
        public constructor(callback: () => void) {
          resized.push(callback);
        }
        public observe(): void {}
        public disconnect(): void {}
      },
    );
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        public observe(): void {}
        public disconnect(): void {}
      },
    );
  });

  afterEach(() => {
    renderer?.destroy();
    renderer = undefined;
    resized.length = 0;
    vi.unstubAllGlobals();
  });

  /**
   * A canvas with a 2D context: jsdom has none, and nothing here draws.
   */
  const canvasWithContext = () => {
    const canvas = document.createElement("canvas");
    Object.defineProperty(canvas, "getContext", { value: () => ({}) });
    return canvas;
  };

  /**
   * A canvas laid out at `side` CSS pixels, drawn under an ancestor scaled
   * by `transform.scale`: change the scale to end the morph.
   */
  const canvasUnder = (side: number, transform: { scale: number }) => {
    const canvas = canvasWithContext();
    Object.defineProperty(canvas, "clientWidth", { value: side });
    Object.defineProperty(canvas, "clientHeight", { value: side });
    canvas.getBoundingClientRect = () =>
      DOMRect.fromRect({
        width: side * transform.scale,
        height: side * transform.scale,
      });
    return canvas;
  };

  for (const ratio of [1, 2]) {
    it(`draws the listening hero at its displayed size under a morph, at DPR ${ratio}`, ({
      expect,
    }) => {
      vi.stubGlobal("devicePixelRatio", ratio);
      const transform = { scale: 0.4 };
      const canvas = canvasUnder(176, transform);

      renderer = LoreSpriteMoods.create(canvas, {}, "listening");
      renderer.start();
      expect(canvas.width).toBe(176 * ratio);
      expect(canvas.height).toBe(176 * ratio);

      // The morph ends: the transform is gone and the layout box never
      // moved, so a browser's ResizeObserver does not fire. The size taken
      // under the scale is the one that stays, and it is already full.
      transform.scale = 1;
      expect(canvas.width).toBe(canvas.clientWidth * ratio);
    });

    it(`draws the header portrait at its displayed size under a morph, at DPR ${ratio}`, ({
      expect,
    }) => {
      vi.stubGlobal("devicePixelRatio", ratio);
      const transform = { scale: 0.4 };
      // A 24 px slot, its canvas 1.8 times as large.
      const side = Math.round(24 * LoreSpritePortraitRenderer.OVERFLOW);
      const canvas = canvasUnder(side, transform);

      renderer = new LoreSpritePortraitRenderer(canvas, {});
      renderer.start();
      expect(canvas.width).toBe(side * ratio);
      expect(canvas.height).toBe(side * ratio);
    });
  }

  it("draws the lens once and never schedules a frame under reduced motion (#Q5905)", ({
    expect,
  }) => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({ matches: true })),
    );
    vi.stubGlobal("devicePixelRatio", 2);
    const arcs: number[] = [];
    const nothing = () => {};
    const canvas = document.createElement("canvas");
    Object.defineProperty(canvas, "clientWidth", { value: 18 });
    Object.defineProperty(canvas, "clientHeight", { value: 18 });
    Object.defineProperty(canvas, "getContext", {
      value: () => ({
        setTransform: nothing,
        clearRect: nothing,
        translate: nothing,
        scale: nothing,
        save: nothing,
        restore: nothing,
        beginPath: nothing,
        fill: nothing,
        stroke: nothing,
        arc: (_x: number, _y: number, radius: number) => arcs.push(radius),
        createRadialGradient: () => ({ addColorStop: nothing }),
      }),
    });

    renderer = new LoreSpriteLensRenderer(canvas, {});
    renderer.start();

    expect(canvas.width).toBe(36);
    // The dial's three arcs, and the whole mark inside its 200 unit box.
    expect(arcs.filter((radius) => radius === 80)).toHaveLength(3);
    expect(Math.max(...arcs)).toBeLessThan(100);
    expect(requestAnimationFrame).not.toHaveBeenCalled();
  });

  it("draws the lens in the theme's own ink when it has one (#Q6589)", ({
    expect,
  }) => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({ matches: true })),
    );
    const nothing = () => undefined;
    const strokesOf = (ink?: string) => {
      const strokes: string[] = [];
      const canvas = document.createElement("canvas");
      if (ink) canvas.style.setProperty("--lore-lens-ink", ink);
      Object.defineProperty(canvas, "getContext", {
        value: () => ({
          setTransform: nothing,
          clearRect: nothing,
          translate: nothing,
          scale: nothing,
          save: nothing,
          restore: nothing,
          beginPath: nothing,
          fill: nothing,
          stroke: nothing,
          arc: nothing,
          createRadialGradient: () => ({ addColorStop: nothing }),
          set strokeStyle(value: string) {
            strokes.push(value);
          },
        }),
      });
      document.body.append(canvas);
      const lens = new LoreSpriteLensRenderer(canvas, {});
      lens.start();
      lens.destroy();
      canvas.remove();
      return strokes;
    };

    expect(strokesOf("217 119 87")[0]).toMatch(/^rgba\(217,119,87,0\.\d+\)$/);
    expect(strokesOf()[0]).toMatch(/^rgba\(24,24,28,0\.\d+\)$/);
  });

  it("follows the layout box when it does change", ({ expect }) => {
    vi.stubGlobal("devicePixelRatio", 1);
    const canvas = canvasWithContext();
    let side = 120;
    Object.defineProperty(canvas, "clientWidth", { get: () => side });
    Object.defineProperty(canvas, "clientHeight", { get: () => side });

    renderer = LoreSpriteMoods.create(canvas, {}, "glitch");
    renderer.start();
    expect(canvas.width).toBe(120);

    side = 240;
    for (const callback of resized) callback();
    expect(canvas.width).toBe(240);
  });

  it("draws again when a custom theme changes the page's style and not its class (#Q6620)", async ({
    expect,
  }) => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({ matches: true })),
    );
    let drawn = 0;
    class Probe extends LoreSpriteLensRenderer {
      protected override draw(): void {
        drawn += 1;
      }
    }
    renderer = new Probe(canvasWithContext(), {});
    renderer.start();
    const before = drawn;
    document.documentElement.style.setProperty("--primary", "#aa3355");

    try {
      await vi.waitFor(() => expect(drawn).toBeGreaterThan(before));
    } finally {
      document.documentElement.style.removeProperty("--primary");
    }
  });
});
