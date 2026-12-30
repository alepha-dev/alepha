/**
 * The dominant colour of a project's icon (#Q6584), which the project
 * sidebar's glow takes so it matches the logo.
 *
 * Read in the browser, off the public icon drawn on a small canvas: nothing
 * is stored, so an icon uploaded long ago has its colour too. The caller
 * caches it by file id.
 */
export class ProjectIconColor {
  /**
   * The side of the canvas the icon is drawn on: 4,096 pixels are plenty for
   * a colour, and cost about a millisecond.
   */
  protected readonly size = 64;
  /**
   * How many slices the hue circle is cut in. A logo's shades of one colour
   * fall in one or two of them.
   */
  protected readonly slices = 24;

  /**
   * The icon's dominant colour as a CSS colour, or `null` when it has none (a
   * black and white logo). Rejects when the icon fails to load.
   */
  public async of(src: string): Promise<string | null> {
    const pixels = await this.pixels(src);
    return pixels ? this.dominant(pixels) : null;
  }

  /**
   * The colour of the hue that holds the most coloured pixels, averaged over
   * them. `pixels` is RGBA, four bytes a pixel.
   *
   * Transparent, near-white, near-black and grey pixels do not count: they
   * are a logo's background and ink, not its colour.
   */
  public dominant(pixels: ArrayLike<number>): string | null {
    const hues = Array.from({ length: this.slices }, () => ({
      weight: 0,
      r: 0,
      g: 0,
      b: 0,
    }));
    let coloured = 0;
    for (let i = 0; i + 3 < pixels.length; i += 4) {
      const r = pixels[i];
      const g = pixels[i + 1];
      const b = pixels[i + 2];
      if (pixels[i + 3] < 128) continue;
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const chroma = max - min;
      // Near-black, a navy background included; near-white, a cream one
      // included; and grey.
      if (max < 72 || max + min > 430) continue;
      if (chroma < 32 || chroma / max < 0.2) continue;
      coloured++;
      const slice =
        hues[Math.floor((this.hue(r, g, b) / 360) * this.slices) % this.slices];
      // A vivid pixel says more about the logo than a washed out one.
      slice.weight += chroma;
      slice.r += r * chroma;
      slice.g += g * chroma;
      slice.b += b * chroma;
    }
    // A few stray pixels (a compression artefact) are not the logo's colour.
    if (coloured < pixels.length / 4 / 200) return null;

    // Each slice with its two neighbours: a colour sitting on the border of
    // two slices would otherwise lose to a smaller one inside a single slice.
    const around = hues.map((_, i) => [
      hues[(i + this.slices - 1) % this.slices],
      hues[i],
      hues[(i + 1) % this.slices],
    ]);
    const sum = (group: typeof hues, key: "weight" | "r" | "g" | "b"): number =>
      group.reduce((total, it) => total + it[key], 0);
    const best = around.reduce((a, b) =>
      sum(b, "weight") > sum(a, "weight") ? b : a,
    );
    const weight = sum(best, "weight");
    if (weight === 0) return null;
    const channel = (key: "r" | "g" | "b") =>
      Math.round(sum(best, key) / weight);
    return `rgb(${channel("r")} ${channel("g")} ${channel("b")})`;
  }

  /**
   * The hue of a colour that has one, in degrees from 0 to 360.
   */
  protected hue(r: number, g: number, b: number): number {
    const max = Math.max(r, g, b);
    const chroma = max - Math.min(r, g, b);
    const sixth =
      max === r
        ? (g - b) / chroma + 6
        : max === g
          ? (b - r) / chroma + 2
          : (r - g) / chroma + 4;
    return (sixth * 60) % 360;
  }

  /**
   * The icon's pixels, or `undefined` when the browser gives no canvas.
   */
  protected async pixels(src: string): Promise<ArrayLike<number> | undefined> {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = this.size;
    canvas.height = this.size;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return undefined;
    context.drawImage(image, 0, 0, this.size, this.size);
    return context.getImageData(0, 0, this.size, this.size).data;
  }
}
