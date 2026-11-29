import { type RefObject, useEffect, useRef } from "react";

interface WindLeaf {
  element: SVGGElement;
  /** Degrees it turns in a full breeze, signed by the way it hangs. */
  flex: number;
  /** How much it trembles on top of that. */
  flutter: number;
  angle: number;
  velocity: number;
}

/**
 * How each leaf of the logo answers the wind: the small flank leaf most,
 * the crown, held at both ends, least.
 */
const LEAVES: Record<string, { flex: number; flutter: number }> = {
  sweep: { flex: 2.3, flutter: 0.5 },
  crown: { flex: 1.3, flutter: 0.35 },
  right: { flex: -1.7, flutter: 0.45 },
  left: { flex: -2.5, flutter: 0.7 },
};

/**
 * Moves the logo's leaves in a wind rather than on a loop: a breeze of
 * smoothed noise with a gust now and then, each leaf sprung toward where
 * the wind pushes it, so it lags, overshoots and trembles on its own. A
 * pointer swept past the logo is a gust too.
 *
 * It turns every `.eco-leaf-wind[data-leaf]` group under the returned ref,
 * waits for the leaves to have met, stops while the logo is off screen or
 * the tab hidden, and does nothing under `prefers-reduced-motion`.
 */
export const useLeafWind = (): RefObject<SVGSVGElement | null> => {
  const ref = useRef<SVGSVGElement>(null);

  useEffect(() => {
    const svg = ref.current;
    if (!svg || typeof IntersectionObserver === "undefined") return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const leaves: WindLeaf[] = [];
    for (const element of svg.querySelectorAll<SVGGElement>(".eco-leaf-wind")) {
      const spec = LEAVES[element.dataset.leaf ?? ""];
      if (spec) leaves.push({ element, ...spec, angle: 0, velocity: 0 });
    }

    const seed = Math.random() * 1000;
    const hash = (i: number, channel: number) => {
      const v = Math.sin(i * 127.1 + (channel + seed) * 311.7) * 43758.5453;
      return v - Math.floor(v);
    };
    const noise = (x: number, channel: number) => {
      const i = Math.floor(x);
      const f = x - i;
      const s = f * f * (3 - 2 * f);
      return hash(i, channel) * (1 - s) + hash(i + 1, channel) * s;
    };

    let frame = 0;
    let visible = true;
    let startedAt = -1;
    let previousAt = -1;
    let gust = 0;
    let last: { x: number; at: number } | null = null;

    const tick = (now: number) => {
      if (startedAt < 0) startedAt = now;
      const dt =
        previousAt < 0 ? 1 / 60 : Math.min((now - previousAt) / 1000, 1 / 20);
      previousAt = now;
      const t = (now - startedAt) / 1000;

      // Still until the leaves have met, then the air picks up.
      const air = Math.min(1, Math.max(0, (t - 1.2) / 1.4));
      const breeze = (noise(t * 0.33, 1) - 0.5) * 1.5;
      const squall = Math.max(0, noise(t * 0.14, 2) - 0.56) * 2.6;
      gust *= Math.exp(-dt * 1.8);
      // Never so hard that a leaf is torn off the letter it makes.
      const wind = Math.max(-1.5, Math.min(1.5, breeze + squall + gust)) * air;

      for (const [index, leaf] of leaves.entries()) {
        const tremble =
          (noise(t * 2.7 + index * 11, 3 + index) - 0.5) *
          leaf.flutter *
          (0.35 + Math.abs(wind)) *
          air;
        const target = leaf.flex * wind + tremble;
        leaf.velocity +=
          ((target - leaf.angle) * 34 - leaf.velocity * 5.2) * dt;
        leaf.angle += leaf.velocity * dt;
        leaf.element.style.transform = `rotate(${leaf.angle.toFixed(3)}deg)`;
      }
      schedule();
    };

    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      if (!visible || document.hidden) {
        previousAt = -1;
        return;
      }
      frame = requestAnimationFrame(tick);
    };

    const seen = new IntersectionObserver((entries) => {
      visible = entries.some((entry) => entry.isIntersecting);
      schedule();
    });
    seen.observe(svg);

    const onMove = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      const box = svg.getBoundingClientRect();
      const dx = event.clientX - (box.left + box.width / 2);
      const dy = event.clientY - (box.top + box.height / 2);
      const near = Math.max(0, 1 - Math.hypot(dx, dy) / (box.width * 1.6));
      const now = performance.now();
      if (last && near > 0) {
        const speed = (event.clientX - last.x) / Math.max(8, now - last.at);
        gust = Math.max(-1.5, Math.min(1.5, gust + speed * near * 0.5));
      }
      last = { x: event.clientX, at: now };
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    document.addEventListener("visibilitychange", schedule);
    schedule();

    return () => {
      cancelAnimationFrame(frame);
      seen.disconnect();
      window.removeEventListener("pointermove", onMove);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, []);

  return ref;
};
