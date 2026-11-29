import { AlephaError } from "alepha";

/**
 * A mote of dust or light, in the canvas's 200 x 200 logical space.
 */
export interface EmblemMote {
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  size: number;
  pixel: boolean;
  spin: number;
}

export interface EmblemRendererOptions {
  /**
   * Lean toward the pointer, anywhere on the page.
   */
  follow?: boolean;
}

/**
 * The life support every product emblem shares with Lore's fairy, so the
 * three read as one family: a 200 x 200 logical canvas scaled to the element
 * and the device pixel ratio (capped at 2), stopped while off screen or in a
 * hidden tab, one still frame under `prefers-reduced-motion`, and two inks
 * followed live from `<html data-theme>`: light on dark, blended additively,
 * or graphite on paper, blended normally.
 *
 * A subclass steps its simulation in `step` and paints it in `paint`.
 */
export abstract class EmblemRenderer {
  protected readonly canvas: HTMLCanvasElement;
  protected readonly context: CanvasRenderingContext2D;
  protected readonly options: EmblemRendererOptions;
  protected readonly reducedMotion: boolean;
  protected readonly seed = Math.random() * 1000;

  protected dark = true;
  protected scale = 1;
  protected frame = 0;
  protected visible = true;
  protected destroyed = false;
  protected startedAt = -1;
  protected previousAt = -1;

  /**
   * The pointer relative to the canvas centre, -1..1 across the viewport,
   * and `near` rising to 1 as it closes in on the emblem itself.
   */
  protected pointer = { x: 0, y: 0, active: false, near: 0 };
  protected nearSmooth = 0;
  protected lean = { x: 0, y: 0 };

  protected motes: EmblemMote[] = [];
  protected spawnDebt = 0;

  protected readonly observers: Array<() => void> = [];

  public constructor(
    canvas: HTMLCanvasElement,
    options: EmblemRendererOptions = {},
  ) {
    this.canvas = canvas;
    this.options = options;
    const context = canvas.getContext("2d");
    if (!context) {
      throw new AlephaError("A 2D canvas context is not available.");
    }
    this.context = context;
    this.reducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
  }

  public start(): void {
    this.readTheme();
    this.resize();
    this.watch();
    if (this.reducedMotion) {
      this.drawStill();
      return;
    }
    this.intro();
    this.schedule();
  }

  public destroy(): void {
    this.destroyed = true;
    cancelAnimationFrame(this.frame);
    for (const stop of this.observers) stop();
  }

  // ─── for subclasses ─────────────────────────────────────────────────────

  /**
   * Advance the simulation by `dt` seconds, `t` seconds after the start.
   */
  protected abstract step(t: number, dt: number): void;

  /**
   * Paint one frame; the context is cleared and scaled to 200 x 200.
   */
  protected abstract paint(t: number): void;

  /**
   * Called once before the first frame, unless motion is reduced.
   */
  protected intro(): void {}

  /**
   * The time a still frame is painted at, once everything has settled.
   */
  protected stillAt(): number {
    return 6;
  }

  // ─── setup ──────────────────────────────────────────────────────────────

  protected watch(): void {
    const resize = new ResizeObserver(() => {
      this.resize();
      if (this.reducedMotion) this.drawStill();
    });
    resize.observe(this.canvas);
    this.observers.push(() => resize.disconnect());

    const theme = new MutationObserver(() => {
      this.readTheme();
      if (this.reducedMotion) this.drawStill();
    });
    theme.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme"],
    });
    this.observers.push(() => theme.disconnect());

    if (this.reducedMotion) return;

    const seen = new IntersectionObserver((entries) => {
      this.visible = entries.some((entry) => entry.isIntersecting);
      this.schedule();
    });
    seen.observe(this.canvas);
    this.observers.push(() => seen.disconnect());

    const onVisibility = () => this.schedule();
    document.addEventListener("visibilitychange", onVisibility);
    this.observers.push(() =>
      document.removeEventListener("visibilitychange", onVisibility),
    );

    if (!this.options.follow) return;
    const onMove = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      const box = this.canvas.getBoundingClientRect();
      const dx = event.clientX - (box.left + box.width / 2);
      const dy = event.clientY - (box.top + box.height / 2);
      this.pointer.x = this.clamp(dx / (window.innerWidth / 2), -1, 1);
      this.pointer.y = this.clamp(dy / (window.innerHeight / 2), -1, 1);
      this.pointer.near = this.clamp(
        1 - Math.hypot(dx, dy) / (box.width * 1.4),
        0,
        1,
      );
      this.pointer.active = true;
    };
    const onLeave = () => {
      this.pointer.active = false;
      this.pointer.near = 0;
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    document.documentElement.addEventListener("pointerleave", onLeave);
    this.observers.push(() => {
      window.removeEventListener("pointermove", onMove);
      document.documentElement.removeEventListener("pointerleave", onLeave);
    });
  }

  protected readTheme(): void {
    const attr = document.documentElement.getAttribute("data-theme");
    this.dark = attr
      ? attr !== "light"
      : document.documentElement.classList.contains("dark");
  }

  protected resize(): void {
    const box = this.canvas.getBoundingClientRect();
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const side = Math.max(1, Math.round(Math.min(box.width, box.height)));
    this.canvas.width = Math.round(side * ratio);
    this.canvas.height = Math.round(side * ratio);
    this.scale = (side * ratio) / 200;
  }

  protected schedule(): void {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    if (this.destroyed || !this.visible || document.hidden) {
      // A pause must not read as a long frame on resume.
      this.previousAt = -1;
      return;
    }
    this.frame = requestAnimationFrame((now) => this.tick(now));
  }

  protected tick(now: number): void {
    if (this.startedAt < 0) this.startedAt = now;
    const dt =
      this.previousAt < 0
        ? 1 / 60
        : Math.min((now - this.previousAt) / 1000, 1 / 20);
    this.previousAt = now;
    const t = (now - this.startedAt) / 1000;
    this.stepPointer(dt);
    this.step(t, dt);
    this.draw(t);
    this.schedule();
  }

  protected stepPointer(dt: number): void {
    this.nearSmooth +=
      (this.pointer.near - this.nearSmooth) * Math.min(1, dt * 4);
    const tx = this.pointer.active ? this.pointer.x : 0;
    const ty = this.pointer.active ? this.pointer.y : 0;
    const k = Math.min(1, dt * 3);
    this.lean.x += (tx - this.lean.x) * k;
    this.lean.y += (ty - this.lean.y) * k;
  }

  protected drawStill(): void {
    this.motes = [];
    this.draw(this.stillAt());
  }

  protected draw(t: number): void {
    const ctx = this.context;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(this.scale, 0, 0, this.scale, 0, 0);
    this.paint(t);
  }

  // ─── ink ────────────────────────────────────────────────────────────────

  /**
   * The one ink everything is drawn in, at `alpha`: near-white on dark,
   * graphite on paper, as Lore's fairy.
   */
  protected ink(alpha: number): string {
    const a = this.clamp(alpha, 0, 1).toFixed(3);
    return this.dark ? `rgba(236,240,248,${a})` : `rgba(24,24,28,${a})`;
  }

  /**
   * Light adds up on dark; on paper it is laid down as a shade.
   */
  protected light(): void {
    this.context.globalCompositeOperation = this.dark
      ? "lighter"
      : "source-over";
  }

  /**
   * Erase what is behind a shape, so a solid surface hides the light and
   * lines behind it without painting the page's background.
   */
  protected occlude(path: Path2D, alpha = 1): void {
    const ctx = this.context;
    ctx.save();
    ctx.globalCompositeOperation = "destination-out";
    ctx.fillStyle = `rgba(0,0,0,${alpha})`;
    ctx.fill(path);
    ctx.restore();
  }

  protected glow(x: number, y: number, radius: number, alpha: number): void {
    if (alpha <= 0.002 || radius <= 0) return;
    const ctx = this.context;
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, this.ink(alpha));
    gradient.addColorStop(0.35, this.ink(alpha * 0.42));
    gradient.addColorStop(1, this.ink(0));
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
  }

  // ─── dust ───────────────────────────────────────────────────────────────

  protected stepMotes(t: number, dt: number, fall = 6, drag = 0.9): void {
    for (const mote of this.motes) {
      mote.age += dt;
      mote.vx *= 1 - dt * drag;
      mote.vy *= 1 - dt * drag;
      mote.vy += fall * dt;
      mote.vx +=
        (this.noise(mote.y * 0.05 + t * 0.6, mote.size * 7) - 0.5) * 18 * dt;
      mote.x += mote.vx * dt;
      mote.y += mote.vy * dt;
    }
    this.motes = this.motes.filter((mote) => mote.age < mote.life);
  }

  protected drawMotes(): void {
    const ctx = this.context;
    for (const mote of this.motes) {
      const k = mote.age / mote.life;
      // In fast, out slow; a pixel stutters as it dies, a glitch.
      let alpha = Math.min(1, k * 8) * (1 - k) ** 1.6;
      if (mote.pixel && k > 0.6 && Math.random() < 0.35) alpha *= 0.15;
      alpha *= this.dark ? 0.9 : 0.6;
      if (alpha < 0.01) continue;
      if (mote.pixel) {
        ctx.save();
        ctx.translate(mote.x, mote.y);
        ctx.rotate(mote.spin * mote.age);
        ctx.fillStyle = this.ink(alpha);
        const s = mote.size * 1.25;
        ctx.fillRect(-s / 2, -s / 2, s, s);
        ctx.restore();
      } else {
        this.glow(mote.x, mote.y, mote.size * 2.2, alpha);
      }
    }
  }

  // ─── math ───────────────────────────────────────────────────────────────

  /**
   * Smooth value noise in 0..1, two octaves, one stream per `channel`.
   */
  protected noise(x: number, channel: number): number {
    const octave = (v: number, salt: number) => {
      const i = Math.floor(v);
      const f = v - i;
      const s = f * f * (3 - 2 * f);
      return (
        this.hash(i, channel + salt) * (1 - s) +
        this.hash(i + 1, channel + salt) * s
      );
    };
    return octave(x, 0) * 0.68 + octave(x * 2.3 + 17, 31) * 0.32;
  }

  protected hash(i: number, channel: number): number {
    const v = Math.sin(i * 127.1 + (channel + this.seed) * 311.7) * 43758.5453;
    return v - Math.floor(v);
  }

  /**
   * A double beat, then rest: the pulse of a light, about once every 1.7 s.
   */
  protected heartbeat(t: number): number {
    const phase = this.fract(t / 1.7);
    const bump = (center: number, spread: number) =>
      Math.exp(-(((phase - center) / spread) ** 2));
    return bump(0.08, 0.045) + bump(0.24, 0.06) * 0.6;
  }

  protected along(points: number[][], k: number): [number, number] {
    let total = 0;
    const lengths: number[] = [];
    for (let i = 1; i < points.length; i++) {
      const d = Math.hypot(
        points[i][0] - points[i - 1][0],
        points[i][1] - points[i - 1][1],
      );
      lengths.push(d);
      total += d;
    }
    let remaining = k * total;
    for (let i = 1; i < points.length; i++) {
      const d = lengths[i - 1];
      if (remaining <= d) {
        const f = d === 0 ? 0 : remaining / d;
        return [
          points[i - 1][0] + (points[i][0] - points[i - 1][0]) * f,
          points[i - 1][1] + (points[i][1] - points[i - 1][1]) * f,
        ];
      }
      remaining -= d;
    }
    const last = points[points.length - 1];
    return [last[0], last[1]];
  }

  protected easeOutBack(k: number, c = 1.6): number {
    const x = k - 1;
    return 1 + (c + 1) * x ** 3 + c * x ** 2;
  }

  protected easeInOut(k: number): number {
    return k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2;
  }

  protected fract(v: number): number {
    return v - Math.floor(v);
  }

  protected clamp(v: number, min: number, max: number): number {
    return Math.max(min, Math.min(max, v));
  }
}
