import { LoreSpriteRenderer } from "@lore/core/web";

/**
 * The companion on the app's opening (#Q5947): the same drawing as
 * everywhere, always lit for the dark, answering a finger rather than a
 * mouse. She looks at it and drifts toward it, and a tap on her sends a ring
 * out of her lens.
 */
export class LoreSpriteStageRenderer extends LoreSpriteRenderer {
  protected time = 0;

  protected override readTheme(): void {
    this.dark = true;
  }

  protected override step(t: number, dt: number): void {
    this.time = t;
    super.step(t, dt);
  }

  /**
   * Where a finger is, in the page's pixels, or nowhere.
   */
  public lookAt(point?: { x: number; y: number }): void {
    if (!point) {
      this.pointer.active = false;
      this.pointer.near = 0;
      return;
    }
    const box = this.canvas.getBoundingClientRect();
    const dx = point.x - (box.left + box.width / 2);
    const dy = point.y - (box.top + box.height / 2);
    this.pointer.x = this.clamp(dx / (window.innerWidth / 2), -1, 1);
    this.pointer.y = this.clamp(dy / (window.innerHeight / 2), -1, 1);
    this.pointer.near = this.clamp(
      1 - Math.hypot(dx, dy) / (box.width * 0.9),
      0,
      1,
    );
    this.pointer.active = true;
  }

  public pulse(): void {
    this.pings.push(this.time);
    this.velocity.y -= 34;
  }

  /**
   * The centre of her lens, in the page's pixels.
   */
  public lens(): { x: number; y: number } {
    const box = this.canvas.getBoundingClientRect();
    const { x, y } = this.center();
    return {
      x: box.left + (x / 200) * box.width,
      y: box.top + (y / 200) * box.height,
    };
  }
}
