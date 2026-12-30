/**
 * Arithmetic on `#rrggbb` colours: what a custom theme derives from the few it
 * is given, and how well they read on each other.
 */
export class HexColors {
  public static readonly BLACK = "#000000";
  public static readonly WHITE = "#ffffff";

  /**
   * A colour as somebody types it (`#1A2B3C`, `1a2b3c`, `#abc`), written
   * `#rrggbb`, or `undefined` when it is not one yet.
   */
  public static parse(text: string): string | undefined {
    const digits = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text.trim())?.[1];
    if (!digits) return undefined;
    const full =
      digits.length === 3 ? digits.replaceAll(/./g, (it) => it + it) : digits;
    return `#${full.toLowerCase()}`;
  }

  /**
   * `share` of `over` laid on `color`, from 0 (none) to 1 (all of it), channel
   * by channel, as a browser composites a translucent colour.
   */
  public static mix(color: string, over: string, share: number): string {
    const top = HexColors.channels(over);
    return HexColors.hex(
      HexColors.channels(color).map(
        (it, i) => it * (1 - share) + top[i]! * share,
      ),
    );
  }

  /**
   * The WCAG contrast ratio of two colours, from 1 to 21.
   */
  public static contrast(a: string, b: string): number {
    const [dark, light] = [HexColors.luminance(a), HexColors.luminance(b)].sort(
      (x, y) => x - y,
    );
    return (light! + 0.05) / (dark! + 0.05);
  }

  /**
   * Black or white, whichever reads best on `fill`.
   */
  public static readable(fill: string): string {
    return HexColors.contrast(HexColors.WHITE, fill) >=
      HexColors.contrast(HexColors.BLACK, fill)
      ? HexColors.WHITE
      : HexColors.BLACK;
  }

  protected static luminance(color: string): number {
    const [r, g, b] = HexColors.channels(color).map((it) => {
      const value = it / 255;
      return value <= 0.04045
        ? value / 12.92
        : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  }

  protected static channels(color: string): number[] {
    return [1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16));
  }

  protected static hex(channels: number[]): string {
    return `#${channels
      .map((it) => Math.round(it).toString(16).padStart(2, "0"))
      .join("")}`;
  }
}
