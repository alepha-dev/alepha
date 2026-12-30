import {
  type LoreSpriteOptions,
  LoreSpriteRenderer,
} from "./LoreSpriteRenderer.ts";

/**
 * The companion's lens alone, for a mark of 14 to 24 px: her eye, with her
 * dial turning around it. It says "a bot is working" where a spinner would
 * (#Q5905).
 *
 * At that size her figure is a smudge, and so are her own strokes: the dial
 * is drawn 0.6 units wide in a 200 unit box, a tenth of a pixel here. So
 * this is an optical cut, as a typeface has one for small text: the same
 * three arcs, glass, pupil, blink and heartbeat, in fewer and thicker
 * strokes. The wings, the dust, the ticks and the pings are left out.
 *
 * It keeps her clock and her gaze, which is what makes it hers: the pupil
 * glances and blinks at random, so the mark never reads as a loop. The dial
 * turns one way, faster then slower, without ever stopping.
 *
 * A theme may give it a colour of its own, `--lore-lens-ink`, an RGB triplet
 * (`217 119 87`). Without one it is drawn in her ink, like the rest of her.
 */
export class LoreSpriteLensRenderer extends LoreSpriteRenderer {
  protected themeInk?: string;

  public constructor(canvas: HTMLCanvasElement, options: LoreSpriteOptions) {
    super(canvas, options);
    this.nextPingAt = Number.POSITIVE_INFINITY;
  }

  protected override readTheme(): void {
    super.readTheme();
    const ink = getComputedStyle(this.canvas)
      .getPropertyValue("--lore-lens-ink")
      .trim();
    this.themeInk = ink ? ink.split(/\s+/).join(",") : undefined;
  }

  protected override ink(alpha: number): string {
    if (!this.themeInk) return super.ink(alpha);
    return `rgba(${this.themeInk},${this.clamp(alpha, 0, 1).toFixed(3)})`;
  }

  protected override introBurst(): void {
    // No dust to gather: it would be drawn under a pixel.
  }

  protected override stepMotes(): void {
    // No trail either, for the same reason.
  }

  protected override draw(t: number): void {
    const ctx = this.context;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(this.scale, 0, 0, this.scale, 0, 0);
    ctx.translate(100, 100);

    // In over half a second: she takes the place of nothing, so quickly.
    const intro = this.reducedMotion ? 1 : this.clamp(t / 0.5, 0, 1);
    const grow = 0.8 + 0.2 * this.easeOutBack(intro);
    ctx.scale(grow, grow);

    const pulse = this.heartbeat(t);
    this.drawDisc(84, (0.12 + pulse * 0.12) * intro, 0);
    this.drawDial(t, intro);
    this.drawEye(t, intro, pulse);
  }

  /**
   * Her dial's three arcs, each fainter than the one before, so the turn
   * has a direction to it.
   */
  protected drawDial(t: number, intro: number): void {
    const ctx = this.context;
    // From her own seed, so two bots at work do not turn in step.
    const phase = t * 1.5 + this.seed;
    const turn = phase + Math.sin(phase) * 0.45;
    const length = Math.PI * (0.36 + 0.1 * Math.sin(phase + 1));
    ctx.lineCap = "round";
    ctx.lineWidth = 12;
    for (let i = 0; i < 3; i++) {
      const start = turn + (i * Math.PI * 2) / 3;
      ctx.strokeStyle = this.ink((0.85 - i * 0.22) * intro);
      ctx.beginPath();
      ctx.arc(0, 0, 80, start, start + length);
      ctx.stroke();
    }
  }

  /**
   * The glass, and the pupil in it: where she looks, shut for a blink.
   */
  protected drawEye(t: number, intro: number, pulse: number): void {
    const ctx = this.context;
    this.drawDisc(52, 0.26 * intro, 0.8);

    const blinking = t >= this.blinkAt && t < this.blinkAt + 0.16;
    const lid = blinking
      ? 1 - Math.sin(((t - this.blinkAt) / 0.16) * Math.PI) * 0.9
      : 1;
    ctx.save();
    ctx.translate(this.gaze.x * 20, this.gaze.y * 20);
    ctx.scale(1, lid);
    this.drawDisc(27 + pulse * 5, intro, 0.7);
    ctx.restore();
  }

  /**
   * A disc of her light: full up to `solid` of its radius, then fading out.
   */
  protected drawDisc(radius: number, alpha: number, solid: number): void {
    const ctx = this.context;
    const gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, radius);
    gradient.addColorStop(0, this.ink(alpha));
    gradient.addColorStop(solid, this.ink(alpha));
    gradient.addColorStop(1, this.ink(0));
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    ctx.fill();
  }
}
