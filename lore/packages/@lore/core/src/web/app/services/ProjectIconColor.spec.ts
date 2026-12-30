import { describe, it } from "vitest";

import { ProjectIconColor } from "./ProjectIconColor.ts";

type Rgba = [r: number, g: number, b: number, a?: number];

/**
 * An image of flat areas: how many pixels of each colour.
 */
const image = (...areas: [pixels: number, color: Rgba][]): number[] =>
  areas.flatMap(([pixels, [r, g, b, a = 255]]) =>
    Array.from({ length: pixels }, () => [r, g, b, a]).flat(),
  );

const channels = (color: string | null) =>
  (color?.match(/\d+/g) ?? []).map(Number);

describe("ProjectIconColor", () => {
  const colors = new ProjectIconColor();

  it("takes a logo's colour, not its background or its ink", ({ expect }) => {
    const green: Rgba = [30, 160, 90];
    for (const background of [
      [255, 255, 255],
      [250, 248, 245],
      [0, 0, 0],
      [18, 20, 24],
      [10, 20, 45],
      [13, 17, 60],
      [255, 240, 200],
      [250, 235, 215],
      [128, 128, 128],
      [255, 0, 0, 0],
    ] as Rgba[]) {
      expect(colors.dominant(image([900, background], [100, green]))).toBe(
        "rgb(30 160 90)",
      );
    }
  });

  it("takes the colour that covers the most, over a smaller accent", ({
    expect,
  }) => {
    expect(
      colors.dominant(image([600, [40, 90, 200]], [150, [230, 60, 50]])),
    ).toBe("rgb(40 90 200)");
  });

  it("adds the shades of one colour up, those of a red on both ends of the hue circle too", ({
    expect,
  }) => {
    const [r, g, b] = channels(
      colors.dominant(
        image([300, [220, 40, 50]], [300, [220, 50, 40]], [400, [40, 90, 200]]),
      ),
    );
    expect(r).toBe(220);
    expect(g).toBe(45);
    expect(b).toBe(45);
  });

  it("has no colour for a black and white logo, a blank one, or a few stray pixels", ({
    expect,
  }) => {
    expect(
      colors.dominant(image([700, [255, 255, 255]], [300, [10, 10, 10]])),
    ).toBeNull();
    expect(colors.dominant(image([1000, [90, 20, 20, 0]]))).toBeNull();
    expect(colors.dominant([])).toBeNull();
    expect(
      colors.dominant(image([998, [255, 255, 255]], [2, [220, 40, 50]])),
    ).toBeNull();
  });
});
