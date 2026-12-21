import { HapticsProvider, SplashScreenProvider } from "@alepha/capacitor";
import { $hook, $inject } from "alepha";
import { $logger } from "alepha/logger";

import { LoreSpriteStageRenderer } from "./LoreSpriteStageRenderer.ts";

/**
 * The app's opening, one continuous scene (#Q5947).
 *
 * The companion comes alive on a night sky while the app boots, stays where
 * she is when the first page's words arrive, and the app is entered through
 * her lens. One canvas from the first frame to the last, so nothing is ever
 * swapped.
 *
 * Plain DOM, started before React: the boot itself is what it covers. A page
 * draws into `slot` through a portal (`NativeStagePage`) and holds the stage
 * with `claim`. It opens once the first screen has settled, healthy or
 * failed, and nobody holds it: a failure is never left behind the scene.
 */
export class NativeStage {
  /**
   * How long her entrance takes to finish: the least the scene lasts, and
   * nothing more than the boot when the boot is slower.
   */
  protected static readonly ENTRANCE_MS = 1350;

  /**
   * How long an opening holds after its last page left, for the next one to
   * claim it in the same navigation.
   */
  protected static readonly HANDOVER_MS = 80;

  protected static readonly LEAN_MS = 180;
  protected static readonly OPEN_MS = 760;

  protected readonly log = $logger();
  protected readonly haptics = $inject(HapticsProvider);
  protected readonly splash = $inject(SplashScreenProvider);

  /**
   * Where a page draws while the stage is up.
   */
  public slot?: HTMLElement;

  protected root?: HTMLElement;
  protected canvas?: HTMLCanvasElement;
  protected sprite?: LoreSpriteStageRenderer;
  protected startedAt = 0;
  protected claims = 0;
  protected settled = false;
  protected opening = false;

  /**
   * The first thing the app does. The system's splash is the same plain
   * night, so it goes as soon as the stage has painted.
   */
  public launch(): void {
    if (typeof document === "undefined") {
      return;
    }
    this.mount();
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        this.splash
          .hide()
          .catch((error) => this.log.warn("Could not hide the splash", error));
      }),
    );
  }

  protected readonly onSettled = $hook({
    on: "react:boot:settled",
    handler: () => {
      if (this.settled) {
        return;
      }
      this.settled = true;
      const played = performance.now() - this.startedAt;
      this.openIn(Math.max(0, NativeStage.ENTRANCE_MS - played));
    },
  });

  /**
   * Hold the stage for a page. Returns the release.
   */
  public claim(): () => void {
    this.claims += 1;
    this.mount();
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      this.claims -= 1;
      this.openIn(NativeStage.HANDOVER_MS);
    };
  }

  protected openIn(ms: number): void {
    setTimeout(() => {
      if (this.settled && this.claims === 0) {
        void this.open();
      }
    }, ms);
  }

  protected mount(): void {
    if (this.root) {
      return;
    }
    this.opening = false;
    this.startedAt = performance.now();

    const root = document.createElement("div");
    root.className = "lore-stage dark";
    const canvas = document.createElement("canvas");
    canvas.className = "lore-stage-sprite";
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", "Lore");
    const slot = document.createElement("div");
    slot.className = "lore-stage-slot";
    root.append(canvas, slot);
    document.body.append(root);
    // What `NativeChrome` reads for the status bar: light text over the night.
    document.documentElement.style.colorScheme = "dark";

    this.root = root;
    this.canvas = canvas;
    this.slot = slot;
    this.sprite = new LoreSpriteStageRenderer(canvas, {});
    this.sprite.start();
    this.followFinger(root, canvas);
  }

  protected followFinger(root: HTMLElement, canvas: HTMLElement): void {
    const look = (event: PointerEvent) =>
      this.sprite?.lookAt({ x: event.clientX, y: event.clientY });
    const rest = () => this.sprite?.lookAt();
    root.addEventListener("pointerdown", look, { passive: true });
    root.addEventListener("pointermove", look, { passive: true });
    root.addEventListener("pointerup", rest);
    root.addEventListener("pointercancel", rest);
    canvas.addEventListener("pointerdown", () => {
      this.sprite?.pulse();
      this.vibrate("light");
    });
  }

  /**
   * Through her lens: she leans in, then the page behind her opens from the
   * centre of her eye. A plain fade under reduced motion.
   */
  protected async open(): Promise<void> {
    const { root, sprite, canvas } = this;
    if (!root || !sprite || !canvas || this.opening) {
      return;
    }
    this.opening = true;
    this.vibrate("medium");
    root.style.pointerEvents = "none";

    if (this.reducedMotion()) {
      await root.animate([{ opacity: 1 }, { opacity: 0 }], 200).finished;
      this.unmount();
      return;
    }

    const { x, y } = sprite.lens();
    const reach = Math.hypot(
      Math.max(x, window.innerWidth - x),
      Math.max(y, window.innerHeight - y),
    );
    const box = canvas.getBoundingClientRect();
    canvas.style.transformOrigin = `${x - box.left}px ${y - box.top}px`;
    await this.play((lean, open) => {
      const scale = 1 - 0.07 * Math.sin((lean * Math.PI) / 2) + open * 9;
      canvas.style.transform = `scale(${scale})`;
      const radius = open * (reach + 60);
      if (radius > 0) {
        const mask = `radial-gradient(circle at ${x}px ${y}px, transparent ${radius}px, #000 ${radius * 1.12 + 24}px)`;
        root.style.webkitMaskImage = mask;
        root.style.maskImage = mask;
      }
    });
    this.unmount();
  }

  /**
   * Run the opening's clock: `lean` then `open`, each from 0 to 1.
   */
  protected play(frame: (lean: number, open: number) => void): Promise<void> {
    const start = performance.now();
    return new Promise((done) => {
      const tick = (now: number) => {
        const t = now - start;
        const lean = Math.min(1, t / NativeStage.LEAN_MS);
        const k = Math.min(
          1,
          Math.max(0, (t - NativeStage.LEAN_MS) / NativeStage.OPEN_MS),
        );
        frame(lean, k * k * (3 - 2 * k) * k);
        if (k < 1) {
          requestAnimationFrame(tick);
        } else {
          done();
        }
      };
      requestAnimationFrame(tick);
    });
  }

  protected reducedMotion(): boolean {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  protected vibrate(style: "light" | "medium"): void {
    this.haptics
      .impact(style)
      .catch((error) => this.log.debug("No haptics", error));
  }

  protected unmount(): void {
    this.sprite?.destroy();
    this.root?.remove();
    document.documentElement.style.removeProperty("color-scheme");
    this.root = undefined;
    this.canvas = undefined;
    this.slot = undefined;
    this.sprite = undefined;
  }
}
