type Point = [number, number];

interface Leaf {
  /** Where the stalk meets the blade. */
  base: Point;
  tip: Point;
  /** Half the blade's width at its widest. */
  width: number;
  /** How far the midrib bows, as a share of the leaf's length. */
  bend?: number;
}

interface Tile {
  /** The letter's box, in hundredths of an em. */
  width: number;
  leaves: Leaf[];
  /** The diagonal the teal body is faceted along: two points on it. */
  facet: [Point, Point];
}

/** The line box of a letter, in hundredths of an em: `line-height: 1`. */
const HEIGHT = 100;

/**
 * The leaf each letter of ALEPHA is cut from, in the letter's own box
 * (capitals run from about y 14 to y 85). One large leaf a letter, so the
 * word stays bright, with deeper green showing only past its edges; each
 * lies at its own angle, so the midrib never crosses two letters alike. The
 * first A's leaf climbs its left stroke as the logo's does, and the last A
 * mirrors it: the word closes the way it opens.
 */
const TILES: Tile[] = [
  {
    width: 80,
    leaves: [{ base: [-14, 104], tip: [82, -8], width: 33, bend: 0.06 }],
    facet: [
      [40, 0],
      [80, 70],
    ],
  },
  {
    width: 58,
    leaves: [{ base: [-18, 2], tip: [62, 108], width: 31, bend: -0.07 }],
    facet: [
      [0, 50],
      [58, 100],
    ],
  },
  {
    width: 61,
    leaves: [{ base: [78, 0], tip: [-16, 96], width: 32, bend: 0.07 }],
    facet: [
      [0, 10],
      [61, 80],
    ],
  },
  {
    width: 63,
    leaves: [{ base: [-12, 92], tip: [66, -14], width: 34, bend: -0.06 }],
    facet: [
      [10, 0],
      [63, 90],
    ],
  },
  {
    width: 85,
    leaves: [{ base: [-16, 74], tip: [100, 26], width: 34, bend: 0.08 }],
    facet: [
      [0, 20],
      [85, 96],
    ],
  },
  {
    width: 80,
    leaves: [{ base: [94, 104], tip: [-2, -8], width: 33, bend: -0.06 }],
    facet: [
      [40, 0],
      [0, 70],
    ],
  },
];

const n = (value: number) => value.toFixed(1).replace(/\.0$/, "");
const xy = ([x, y]: Point) => `${n(x)} ${n(y)}`;

/**
 * One leaf as the logo draws them: two flat halves either side of a pale
 * midrib, the upper one bright and the lower one a shade down, a few veins
 * running out toward the tip, and a shadow where it lies on the letter.
 */
const drawLeaf = (leaf: Leaf, id: string): string => {
  const [bx, by] = leaf.base;
  const [tx, ty] = leaf.tip;
  const length = Math.hypot(tx - bx, ty - by);
  const ux = (tx - bx) / length;
  const uy = (ty - by) / length;
  // The normal that points up the page, so the bright half is the lit one.
  const flip = ux < 0 ? -1 : 1;
  const nx = uy * flip;
  const ny = -ux * flip;
  const bow = length * (leaf.bend ?? 0.1);
  const at = (along: number, out: number): Point => [
    bx + ux * length * along + nx * out,
    by + uy * length * along + ny * out,
  ];
  const rib = at(0.5, bow);
  const upper = at(0.42, leaf.width * 2 + bow);
  const lower = at(0.42, -leaf.width * 1.7 + bow);
  const onRib = (s: number): Point => [
    (1 - s) ** 2 * bx + 2 * s * (1 - s) * rib[0] + s * s * tx,
    (1 - s) ** 2 * by + 2 * s * (1 - s) * rib[1] + s * s * ty,
  ];

  const half = (control: Point) =>
    `M${xy(leaf.base)}Q${xy(control)} ${xy(leaf.tip)}Q${xy(rib)} ${xy(leaf.base)}Z`;
  const whole = `M${xy(leaf.base)}Q${xy(upper)} ${xy(leaf.tip)}Q${xy(lower)} ${xy(leaf.base)}Z`;

  let veins = "";
  for (const s of [0.16, 0.3, 0.44, 0.58, 0.72, 0.84]) {
    const [px, py] = onRib(s);
    for (const side of [1, -1]) {
      const reach = 4 * s * (1 - s) * leaf.width * (side > 0 ? 0.92 : 0.78);
      const ex = px + ux * reach * 0.7 + nx * reach * side;
      const ey = py + uy * reach * 0.7 + ny * reach * side;
      const cx = px + ux * reach * 0.15 + nx * reach * side * 0.6;
      const cy = py + uy * reach * 0.15 + ny * reach * side * 0.6;
      veins += `M${n(px)} ${n(py)}Q${n(cx)} ${n(cy)} ${n(ex)} ${n(ey)}`;
    }
  }

  const gradient = (name: string, stops: string[]) =>
    `<linearGradient id="${id}${name}" gradientUnits="userSpaceOnUse" x1="${n(bx)}" y1="${n(by)}" x2="${n(tx)}" y2="${n(ty)}">${stops
      .map(
        (color, index) =>
          `<stop offset="${index / (stops.length - 1)}" stop-color="${color}"/>`,
      )
      .join("")}</linearGradient>`;

  return (
    gradient("a", ["#33a72c", "#49b63b", "#7adb63"]) +
    gradient("b", ["#297f3c", "#2d913b", "#3fa53c"]) +
    `<path d="${whole}" fill="#0f3a31" opacity=".5" transform="translate(1.2 2.6)"/>` +
    `<path d="${half(lower)}" fill="url(#${id}b)"/>` +
    `<path d="${half(upper)}" fill="url(#${id}a)"/>` +
    `<path d="${veins}" fill="none" stroke="#c9f7b4" stroke-width=".8" stroke-linecap="round" opacity=".32"/>` +
    `<path d="M${xy(leaf.base)}Q${xy(rib)} ${xy(leaf.tip)}" fill="none" stroke="#d6ffc4" stroke-width="1.4" stroke-linecap="round" opacity=".62"/>`
  );
};

const drawTile = (tile: Tile): string => {
  const [[ax, ay], [bx, by]] = tile.facet;
  // Under the leaf, more leaf: the deeper greens of the logo, in two tones
  // split on a diagonal. The logo's teal is the shade the letter stands in,
  // rising softly from its foot, the same on every letter.
  const body =
    `<rect width="${tile.width}" height="${HEIGHT}" fill="#2b8a3c"/>` +
    `<path d="M${n(ax)} ${n(ay)}L${n(bx)} ${n(by)}L${tile.width} ${HEIGHT}L0 ${HEIGHT}Z" fill="#267a43"/>`;
  const shade =
    `<linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset=".5" stop-color="#1d524a" stop-opacity="0"/><stop offset=".88" stop-color="#1d524a" stop-opacity=".78"/></linearGradient>` +
    `<rect width="${tile.width}" height="${HEIGHT}" fill="url(#s)"/>`;
  const leaves = tile.leaves
    .map((leaf, index) => drawLeaf(leaf, `l${index}`))
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${tile.width} ${HEIGHT}" preserveAspectRatio="none">${body}${leaves}${shade}</svg>`;
};

const BACKGROUNDS = TILES.map(
  (tile) => `url("data:image/svg+xml,${encodeURIComponent(drawTile(tile))}")`,
);

/**
 * The CSS `background-image` that textures letter `index` of the wordmark:
 * the logo's teal body with its own leaves laid across it. Clipped to the
 * letter by `background-clip: text`; past the sixth letter the tiles repeat.
 */
export const wordmarkTexture = (index: number): string =>
  BACKGROUNDS[index % BACKGROUNDS.length];
