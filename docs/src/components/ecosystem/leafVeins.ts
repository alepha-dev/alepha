type Point = [number, number];

export interface LeafVeins {
  /** The blade the veins are clipped to, as a polygon's `points`. */
  blade: string;
  /** The side veins, one path. */
  veins: string;
  /** The midrib, for a leaf whose own drawing has none. */
  midrib?: string;
}

interface LeafSpec {
  blade: Point[];
  /** The midrib, from stalk to tip. */
  rib: Point[];
  /** How far a side vein runs at the widest of the blade. */
  reach: number;
  count: number;
  /** Draw the midrib too: left out where the logo already draws it dark. */
  midrib?: boolean;
}

const n = (value: number) => value.toFixed(1).replace(/\.0$/, "");

/**
 * The veins of one leaf of the logo: side veins leaving the midrib at a
 * leaf's angle, alternating, curving toward the tip, longest where the
 * blade is widest. They overshoot on purpose; the blade's clip trims them.
 */
const grow = (spec: LeafSpec): LeafVeins => {
  const { rib } = spec;
  const lengths: number[] = [];
  let total = 0;
  for (let i = 1; i < rib.length; i++) {
    const d = Math.hypot(rib[i][0] - rib[i - 1][0], rib[i][1] - rib[i - 1][1]);
    lengths.push(d);
    total += d;
  }
  const at = (s: number): { p: Point; u: Point } => {
    let remaining = s * total;
    for (let i = 1; i < rib.length; i++) {
      const d = lengths[i - 1];
      if (remaining <= d || i === rib.length - 1) {
        const f = Math.min(1, remaining / d);
        const [ax, ay] = rib[i - 1];
        const [bx, by] = rib[i];
        return {
          p: [ax + (bx - ax) * f, ay + (by - ay) * f],
          u: [(bx - ax) / d, (by - ay) / d],
        };
      }
      remaining -= d;
    }
    return { p: rib[0], u: [1, 0] };
  };

  let veins = "";
  for (let i = 0; i < spec.count; i++) {
    for (const side of [1, -1]) {
      // Alternate, as on a real leaf: the two sides never leave together.
      const s = 0.12 + ((i + (side > 0 ? 0 : 0.5)) / spec.count) * 0.76;
      const { p, u } = at(s);
      const reach = spec.reach * (0.45 + 2.2 * s * (1 - s));
      const nx = -u[1] * side;
      const ny = u[0] * side;
      const cx = p[0] + u[0] * reach * 0.2 + nx * reach * 0.55;
      const cy = p[1] + u[1] * reach * 0.2 + ny * reach * 0.55;
      const ex = p[0] + u[0] * reach * 0.75 + nx * reach;
      const ey = p[1] + u[1] * reach * 0.75 + ny * reach;
      veins += `M${n(p[0])} ${n(p[1])}Q${n(cx)} ${n(cy)} ${n(ex)} ${n(ey)}`;
    }
  }

  return {
    blade: spec.blade.map(([x, y]) => `${x},${y}`).join(" "),
    veins,
    midrib: spec.midrib
      ? `M${rib.map(([x, y]) => `${x} ${y}`).join("L")}`
      : undefined,
  };
};

/**
 * The veins of the logo's five leaves, in the logo's own 300 x 241 space.
 * Blades and midribs are read off the logo's paths: a blade is the lit part
 * of a leaf, so the veins show where light falls and stay out of the teal
 * body of the A.
 */
export const LOGO_VEINS: Record<
  "sweep" | "sprig" | "crown" | "right" | "left",
  LeafVeins
> = {
  // The long leaf swept across the A as its bar.
  sweep: grow({
    blade: [
      [54, 174],
      [75, 155],
      [103, 138],
      [130, 128],
      [160, 123],
      [187, 119],
      [214, 108],
      [230, 97],
      [233, 93],
      [236, 104],
      [236, 113],
      [231, 131],
      [223, 143],
      [204, 162],
      [192, 166],
      [175, 166],
      [157, 161],
      [139, 153],
      [128, 151],
      [113, 154],
      [81, 158],
    ],
    rib: [
      [81, 158],
      [113, 152],
      [151, 144],
      [178, 141],
      [207, 131],
      [233, 94],
    ],
    reach: 24,
    count: 7,
  }),
  // The small leaf under it, at the foot of the left stroke.
  sprig: grow({
    blade: [
      [48, 208],
      [57, 189],
      [80, 182],
      [87, 182],
      [112, 185],
      [115, 186],
      [110, 196],
      [95, 214],
      [91, 217],
      [60, 213],
      [55, 210],
      [41, 216],
    ],
    rib: [
      [46, 212],
      [65, 205],
      [92, 194],
      [115, 186],
    ],
    reach: 13,
    count: 4,
  }),
  // The leaf at the apex: only its upper half is lit.
  crown: grow({
    blade: [
      [110, 52],
      [112, 47],
      [121, 33],
      [135, 22],
      [150, 15],
      [160, 12],
      [172, 6],
      [174, 6],
      [170, 10],
      [159, 24],
      [154, 29],
      [146, 36],
      [133, 47],
      [128, 53],
      [113, 50],
    ],
    rib: [
      [116, 62],
      [128, 53],
      [146, 36],
      [159, 24],
      [173, 6],
    ],
    reach: 22,
    count: 5,
    midrib: true,
  }),
  // The leaf lying down the right leg.
  right: grow({
    blade: [
      [216, 171],
      [221, 170],
      [236, 166],
      [253, 174],
      [262, 188],
      [281, 224],
      [285, 229],
      [263, 231],
      [259, 229],
      [245, 220],
      [234, 207],
      [228, 195],
      [223, 181],
    ],
    rib: [
      [216, 171],
      [240, 192],
      [258, 207],
      [284, 229],
    ],
    reach: 17,
    count: 5,
  }),
  // The flank leaf on the left stroke: its lit half.
  left: grow({
    blade: [
      [42, 139],
      [51, 119],
      [64, 104],
      [82, 92],
      [103, 82],
      [107, 79],
      [104, 86],
      [91, 101],
      [88, 104],
      [70, 123],
      [62, 134],
    ],
    rib: [
      [58, 138],
      [70, 123],
      [88, 104],
      [91, 101],
      [107, 79],
    ],
    reach: 17,
    count: 5,
    midrib: true,
  }),
};
