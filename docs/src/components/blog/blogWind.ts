/**
 * The wind over a blog picture and the seedling growing in it.
 *
 * One gust field drives everything, so what is seen agrees: bands of faster
 * air travel right to left, the dust they carry speeds up as they pass, and
 * the seedling bends when a band reaches it. The seedling is a spring, so it
 * overshoots and wobbles instead of following the air exactly.
 *
 * Works in the picture's own 960x600 pixels. The dust, the mist and the
 * leaves torn off are drawn on a canvas; the stem and the attached leaves
 * are the SVG's own elements, moved in place.
 */

const WIDTH = 960;
const HEIGHT = 600;

/** One leaf, its base at the origin, its tip 20px along x. */
export const LEAF_PATH = "M0 0 Q 8 -8 20 0 Q 8 6 0 0 Z";

/** The stem at rest, from the ground up. */
export const STEM_PATH = "M0 0 C 0.6 -7 -0.6 -14 0 -21";

const STEM_HEIGHT = 21;

export interface WindLeaf {
  kind: "small" | "left" | "right";
  /** Its base, from where the stem meets the ground. */
  x: number;
  y: number;
  angle: number;
  scale: number;
  /** Where along the stem it is attached, 0 at the ground and 1 at the tip. */
  at: number;
  /** How far a full gust turns it downwind, in degrees. */
  push: number;
  /** When it lets go once the wind has won, in seconds. */
  tearAfter: number;
}

export const LEAVES: WindLeaf[] = [
  {
    kind: "small",
    x: 0.5,
    y: -12,
    angle: -12,
    scale: 0.72,
    at: 0.57,
    push: 38,
    tearAfter: 0.9,
  },
  {
    kind: "left",
    x: 0,
    y: -20,
    angle: -138,
    scale: 1.15,
    at: 0.95,
    push: 22,
    tearAfter: 0,
  },
  {
    kind: "right",
    x: 0,
    y: -21,
    angle: -44,
    scale: 1.25,
    at: 1,
    push: 50,
    tearAfter: 0.35,
  },
];

export const leafTransform = (leaf: WindLeaf) =>
  `translate(${leaf.x} ${leaf.y}) rotate(${leaf.angle}) scale(${leaf.scale})`;

type Point = [number, number];

const clamp = (value: number, low: number, high: number) =>
  Math.min(high, Math.max(low, value));

/**
 * How hard the wind blows at `x` at time `t`, around 0.6 and between 0.15
 * and 1.2. The `x + speed * t` terms are what make the bands travel left.
 */
const gustAt = (x: number, t: number) =>
  clamp(
    0.6 +
      0.3 * Math.sin((x + 260 * t) / 190) +
      0.18 * Math.sin((x + 410 * t) / 97 + 1.7) +
      0.12 * Math.sin(t * 0.9 + 0.4),
    0.15,
    1.2,
  );

/** The stem's curve with its tip pushed `bend` pixels sideways, its length kept. */
const stemCurve = (bend: number): Point[] => {
  const rise = Math.sqrt(1 - (bend / STEM_HEIGHT) ** 2);
  return [
    [0, 0],
    [0.6, -7],
    [-0.6 + 0.55 * bend, -14 * rise],
    [bend, -STEM_HEIGHT * rise],
  ];
};

const curvePoint = (p: Point[], t: number): Point => {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return [
    a * p[0][0] + b * p[1][0] + c * p[2][0] + d * p[3][0],
    a * p[0][1] + b * p[1][1] + c * p[2][1] + d * p[3][1],
  ];
};

/** The curve's direction at `t`, in degrees from straight up, clockwise. */
const curveAngle = (p: Point[], t: number) => {
  const u = 1 - t;
  const dx =
    3 * u * u * (p[1][0] - p[0][0]) +
    6 * u * t * (p[2][0] - p[1][0]) +
    3 * t * t * (p[3][0] - p[2][0]);
  const dy =
    3 * u * u * (p[1][1] - p[0][1]) +
    6 * u * t * (p[2][1] - p[1][1]) +
    3 * t * t * (p[3][1] - p[2][1]);
  return (Math.atan2(dx, -dy) * 180) / Math.PI;
};

const REST = stemCurve(0);

/** A speck of dust carried by the wind. The near ones are bigger and faster. */
interface Mote {
  x: number;
  y: number;
  vx: number;
  vy: number;
  depth: number;
  size: number;
  alpha: number;
  seed: number;
}

/** A patch of mist drifting low over the hills. */
interface Wisp {
  x: number;
  y: number;
  rx: number;
  ry: number;
  alpha: number;
  speed: number;
}

/** A leaf torn off, tumbling in the air. */
interface Flyer {
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  spin: number;
  scale: number;
  age: number;
  seed: number;
}

export interface BlogWindScene {
  canvas: HTMLCanvasElement;
  svg: SVGSVGElement;
  /** Where the stem meets the ground, in the picture's pixels. */
  origin: { x: number; y: number };
}

export interface BlogWindState {
  wind: boolean;
  /** The wind has won: the leaves let go, one after the other. */
  bare: boolean;
  /** Counts the times the leaves grew back: a new one means new leaf elements. */
  generation: number;
}

export class BlogWind {
  protected readonly scene: BlogWindScene;
  protected readonly leafShape = new Path2D(LEAF_PATH);

  protected state: BlogWindState = { wind: false, bare: false, generation: 0 };
  protected frame = 0;
  protected last = 0;
  protected time = 0;

  /** 0 in still air, 1 once the wind is established. */
  protected strength = 0;
  /** The stem's tip, pixels off its rest position, and its speed. */
  protected bend = 0;
  protected bendSpeed = 0;

  protected stem: SVGPathElement | null = null;
  protected leafNodes: SVGGElement[] = [];
  protected torn: boolean[] = LEAVES.map(() => false);
  protected tearClock = 0;

  protected motes: Mote[] = [];
  protected wisps: Wisp[] = [];
  protected flyers: Flyer[] = [];

  constructor(scene: BlogWindScene) {
    this.scene = scene;
    this.collect();
    this.motes = Array.from({ length: 110 }, () => this.mote(true));
    this.wisps = Array.from({ length: 6 }, () => ({
      x: Math.random() * WIDTH,
      y: 330 + Math.random() * 150,
      rx: 130 + Math.random() * 150,
      ry: 12 + Math.random() * 16,
      alpha: 0.03 + Math.random() * 0.04,
      speed: 0.5 + Math.random() * 0.5,
    }));
  }

  public update(state: BlogWindState) {
    if (state.generation !== this.state.generation) {
      this.torn = LEAVES.map(() => false);
      this.tearClock = 0;
    }
    this.state = state;
    this.collect();
    if (state.wind && !this.frame) {
      this.last = performance.now();
      this.frame = requestAnimationFrame(this.tick);
    }
  }

  public dispose() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  protected collect() {
    const { svg } = this.scene;
    this.stem = svg.querySelector(".eco-sprout-stem");
    this.leafNodes = [
      ...svg.querySelectorAll<SVGGElement>(".eco-sprout-leafpos"),
    ];
  }

  protected mote(anywhere: boolean): Mote {
    const depth = 0.25 + Math.random() ** 1.6 * 0.75;
    return {
      x: anywhere ? Math.random() * WIDTH : WIDTH + Math.random() * 80,
      // More dust near the ground than high in the sky.
      y: HEIGHT * (0.2 + 0.8 * Math.sqrt(Math.random())),
      vx: 0,
      vy: 0,
      depth,
      size: 0.5 + depth * 1.3,
      alpha: 0.1 + depth * 0.45 * Math.random(),
      seed: Math.random() * 6.28,
    };
  }

  protected tick = (now: number) => {
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    this.time += dt;

    const target = this.state.wind ? 1 : 0;
    this.strength += ((target - this.strength) * dt) / (target ? 1 : 1.6);

    this.sway(dt);
    this.tear(dt);
    this.draw(dt);

    const settled =
      !this.state.wind &&
      this.strength < 0.004 &&
      Math.abs(this.bend) < 0.05 &&
      Math.abs(this.bendSpeed) < 0.05 &&
      this.flyers.length === 0;

    if (settled) {
      this.rest();
      this.frame = 0;
      return;
    }
    this.frame = requestAnimationFrame(this.tick);
  };

  /** Bends the stem under the gust passing over it, and turns its leaves downwind. */
  protected sway(dt: number) {
    const { origin } = this.scene;
    const gust = gustAt(origin.x, this.time) * this.strength;
    // A bare stem catches less wind than one carrying leaves.
    const load = this.torn.every(Boolean) ? 0.55 : 1;

    const pull = 90 * (-11 * gust * load - this.bend) - 7 * this.bendSpeed;
    this.bendSpeed += pull * dt;
    this.bend = clamp(this.bend + this.bendSpeed * dt, -15, 15);

    const curve = stemCurve(this.bend);
    const [, c1, c2, tip] = curve;
    this.stem?.setAttribute(
      "d",
      `M0 0 C ${c1[0]} ${c1[1]} ${c2[0].toFixed(2)} ${c2[1].toFixed(2)} ${tip[0].toFixed(2)} ${tip[1].toFixed(2)}`,
    );

    LEAVES.forEach((leaf, i) => {
      const node = this.leafNodes[i];
      if (!node || this.torn[i]) return;
      const pose = this.pose(leaf, i, curve, gust);
      node.setAttribute(
        "transform",
        `translate(${pose.x.toFixed(2)} ${pose.y.toFixed(2)}) rotate(${pose.angle.toFixed(2)}) scale(${leaf.scale})`,
      );
    });
  }

  /** Where a leaf is on the bent stem, and how the wind turns and shakes it. */
  protected pose(leaf: WindLeaf, i: number, curve: Point[], gust: number) {
    const [x, y] = curvePoint(curve, leaf.at);
    const [restX, restY] = curvePoint(REST, leaf.at);
    const flutter =
      (Math.sin(this.time * 31 + i * 2.1) +
        0.6 * Math.sin(this.time * 47 + i * 4.3)) *
      5 *
      gust;
    return {
      x: leaf.x + x - restX,
      y: leaf.y + y - restY,
      angle:
        leaf.angle +
        curveAngle(curve, leaf.at) -
        curveAngle(REST, leaf.at) -
        leaf.push * gust +
        flutter,
    };
  }

  /** Lets the leaves go, one after the other, once the wind has won. */
  protected tear(dt: number) {
    if (!this.state.bare) return;
    this.tearClock += dt;
    const { origin } = this.scene;
    const curve = stemCurve(this.bend);
    const gust = gustAt(origin.x, this.time) * this.strength;

    LEAVES.forEach((leaf, i) => {
      if (this.torn[i] || this.tearClock < leaf.tearAfter) return;
      this.torn[i] = true;
      const node = this.leafNodes[i];
      if (node) node.style.opacity = "0";
      const pose = this.pose(leaf, i, curve, gust);
      this.flyers.push({
        x: origin.x + pose.x,
        y: origin.y + pose.y,
        vx: this.bendSpeed,
        vy: 0,
        angle: (pose.angle * Math.PI) / 180,
        spin: -2,
        scale: leaf.scale,
        age: 0,
        seed: Math.random() * 6.28,
      });
    });
  }

  protected draw(dt: number) {
    const { canvas } = this.scene;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const width = Math.round(canvas.clientWidth * ratio);
    const height = Math.round(canvas.clientHeight * ratio);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.setTransform(width / WIDTH, 0, 0, height / HEIGHT, 0, 0);
    ctx.clearRect(0, 0, WIDTH, HEIGHT);

    this.drawWisps(ctx, dt);
    this.drawMotes(ctx, dt);
    this.drawFlyers(ctx, dt);
    ctx.globalAlpha = 1;
  }

  protected drawWisps(ctx: CanvasRenderingContext2D, dt: number) {
    for (const wisp of this.wisps) {
      const gust = gustAt(wisp.x, this.time) * this.strength;
      wisp.x -= (50 + 70 * wisp.speed) * gust * dt;
      if (wisp.x < -wisp.rx) wisp.x = WIDTH + wisp.rx;

      ctx.save();
      ctx.translate(wisp.x, wisp.y);
      ctx.scale(wisp.rx, wisp.ry);
      const mist = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      mist.addColorStop(0, `rgb(255 255 255 / ${wisp.alpha})`);
      mist.addColorStop(1, "rgb(255 255 255 / 0)");
      ctx.globalAlpha = Math.min(1, this.strength * 1.2);
      ctx.fillStyle = mist;
      ctx.fillRect(-1, -1, 2, 2);
      ctx.restore();
    }
  }

  protected drawMotes(ctx: CanvasRenderingContext2D, dt: number) {
    ctx.strokeStyle = "#fff";
    ctx.lineCap = "round";
    const ease = Math.min(1, dt * 4);

    this.motes.forEach((mote, i) => {
      const gust = gustAt(mote.x, this.time) * this.strength;
      const eddy =
        Math.sin(mote.x / 70 + this.time * 1.3 + mote.seed) *
        Math.cos(mote.y / 50 - this.time * 0.7 + mote.seed);
      // The dust has weight: it takes a moment to follow the air.
      mote.vx += (-(120 + 420 * mote.depth) * gust - mote.vx) * ease;
      mote.vy += (eddy * 55 * mote.depth * this.strength + 6 - mote.vy) * ease;
      mote.x += mote.vx * dt;
      mote.y += mote.vy * dt;

      if (mote.x < -30 || mote.y < HEIGHT * 0.1 || mote.y > HEIGHT + 10) {
        this.motes[i] = this.mote(false);
        return;
      }

      // Drawn from where it was a moment ago, so a fast one reads as a streak.
      ctx.globalAlpha = mote.alpha * Math.min(1, this.strength * 1.2);
      ctx.lineWidth = mote.size;
      ctx.beginPath();
      ctx.moveTo(mote.x, mote.y);
      ctx.lineTo(mote.x - mote.vx * 0.04, mote.y - mote.vy * 0.04);
      ctx.stroke();
    });
  }

  protected drawFlyers(ctx: CanvasRenderingContext2D, dt: number) {
    const ease = Math.min(1, dt * 3);

    this.flyers = this.flyers.filter((leaf) => {
      const gust = gustAt(leaf.x, this.time) * this.strength;
      leaf.age += dt;
      // Carried by the air, pulled down, and lifted now and then as it tumbles.
      leaf.vx += (-430 * gust - leaf.vx) * ease;
      leaf.vy +=
        (70 + Math.sin(leaf.age * 8 + leaf.seed) * 110 * gust - leaf.vy) * ease;
      leaf.spin += (-7 * gust - 0.6 - leaf.spin) * ease;
      leaf.x += leaf.vx * dt;
      leaf.y += leaf.vy * dt;
      leaf.angle += leaf.spin * dt;

      // Out of the picture, or lying too long once the wind dropped.
      const fade = 1 - clamp((leaf.age - 5) / 1.5, 0, 1);
      if (leaf.x < -40 || leaf.y > HEIGHT + 40 || fade === 0) return false;

      ctx.save();
      ctx.translate(leaf.x, leaf.y);
      ctx.rotate(leaf.angle);
      // It turns over as it flies: seen edge-on, it thins.
      const flip = 0.3 + 0.7 * Math.abs(Math.cos(leaf.age * 6 + leaf.seed));
      ctx.scale(leaf.scale, leaf.scale * flip);
      const green = ctx.createLinearGradient(0, 0, 20, 0);
      green.addColorStop(0, "#5fae3c");
      green.addColorStop(1, "#a6e872");
      ctx.globalAlpha = fade;
      ctx.shadowColor = "rgb(140 230 100 / 0.45)";
      ctx.shadowBlur = 3;
      ctx.fillStyle = green;
      ctx.fill(this.leafShape);
      ctx.restore();
      return true;
    });
  }

  /** Still air again: the seedling is handed back as it was drawn. */
  protected rest() {
    this.strength = 0;
    this.bend = 0;
    this.bendSpeed = 0;
    this.stem?.setAttribute("d", STEM_PATH);
    LEAVES.forEach((leaf, i) => {
      this.leafNodes[i]?.setAttribute("transform", leafTransform(leaf));
    });
    const { canvas } = this.scene;
    canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
  }
}
