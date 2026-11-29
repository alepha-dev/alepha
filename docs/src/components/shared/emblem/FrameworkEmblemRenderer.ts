import { EmblemRenderer } from "./EmblemRenderer.ts";

type Vec3 = [number, number, number];
/** A 3 x 3 rotation, row-major. */
type Mat3 = number[];

interface Cubelet {
  /** Where it sits in the 3 x 3 x 3 grid, each axis -1, 0 or 1. */
  pos: Vec3;
  /** How it has been turned since the start. */
  rot: Mat3;
  /** A module's mark on each of its six faces, 0 for a plain sticker. */
  marks: number[];
  /** When it lands during the intro, in seconds. */
  delay: number;
  /** Where it flies in from, as a direction. */
  from: Vec3;
}

interface Turn {
  axis: number;
  layer: number;
  dir: number;
  at: number;
  duration: number;
}

interface Satellite {
  radius: number;
  incline: number;
  node: number;
  speed: number;
  phase: number;
  size: number;
  spinAxis: Vec3;
  spin: number;
  mark: number;
}

interface SatelliteState {
  s: Satellite;
  /** Where it is, in camera space. */
  center: Vec3;
  depth: number;
  angle: number;
  /** How far out of the cube it has flown, during the intro. */
  grow: number;
}

interface Face {
  /** The four corners, projected. */
  quad: Array<[number, number]>;
  /** How much light the face catches, 0..1. */
  lit: number;
  /** On the outside of the cube, so it wears a sticker. */
  outer: boolean;
  mark: number;
  /** The key its sticker fires under, if any. */
  key?: string;
}

const IDENTITY: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const HALF = 0.455;
const UNIT = 18.5;
const FOCAL = 11;
const LIGHT: Vec3 = normalize([-0.45, 0.78, 0.62]);

/**
 * Draws the Alepha framework's emblem on a `<canvas>`: a cube of 27 glass
 * modules that keeps solving itself, a layer at a time, with module cubes in
 * orbit around it. The intelligence is the light at its centre, leaking
 * through the seams between the modules.
 *
 * Built like Lore's fairy, from the same rules (see `EmblemRenderer`): one
 * ink, additive light on dark, thin strokes, and a simulation rather than a
 * loop. The whole cube turns under smoothed noise, the solving comes in
 * bursts of a few turns with a rest between them, each solved turn sends a
 * ring out and lights a few stickers, and the orbiting modules spin on their
 * own axes, each trailing the arc it has just flown.
 */
export class FrameworkEmblemRenderer extends EmblemRenderer {
  protected cubelets: Cubelet[] = [];
  protected satellites: Satellite[] = [];
  protected turn: Turn | null = null;
  protected nextTurnAt = 2.1;
  protected burstLeft = 0;
  protected fires = new Map<string, number>();
  protected pings: number[] = [];
  protected view: Mat3 = IDENTITY;
  protected camera: Mat3 = IDENTITY;
  protected yaw = 0.7;
  /** The core's light, falling through every face of the cube. */
  protected innerLight: CanvasGradient | null = null;

  public constructor(
    canvas: HTMLCanvasElement,
    options: { follow?: boolean } = {},
  ) {
    super(canvas, options);
    let index = 0;
    for (let x = -1; x <= 1; x++) {
      for (let y = -1; y <= 1; y++) {
        for (let z = -1; z <= 1; z++) {
          const marks = [0, 1, 2, 3, 4, 5].map((face) => {
            const r = this.hash(index * 6 + face, 41);
            return r < 0.16 ? 1 : r < 0.27 ? 2 : r < 0.33 ? 3 : 0;
          });
          const depth = Math.abs(x) + Math.abs(y) + Math.abs(z);
          const a = this.hash(index, 7) * Math.PI * 2;
          const b = (this.hash(index, 8) - 0.5) * 1.6;
          this.cubelets.push({
            pos: [x, y, z],
            rot: IDENTITY,
            marks,
            delay: 0.15 + depth * 0.16 + this.hash(index, 9) * 0.16,
            from: normalize([
              x + Math.cos(a) * Math.cos(b) * 0.9,
              y + Math.sin(b) * 0.9,
              z + Math.sin(a) * Math.cos(b) * 0.9,
            ]),
          });
          index++;
        }
      }
    }
    const orbits = [
      [3.5, 0.3, 0.2, 0.38, 0.3],
      [3.9, -0.42, 1.9, -0.27, 0.24],
      [3.3, 0.78, 3.6, 0.33, 0.2],
      [4.1, 0.12, 5.0, 0.21, 0.32],
      [3.7, -0.9, 0.9, -0.35, 0.18],
    ];
    for (const [i, [radius, incline, node, speed, size]] of orbits.entries()) {
      this.satellites.push({
        radius,
        incline,
        node,
        speed,
        phase: this.hash(i, 51) * Math.PI * 2,
        size,
        spinAxis: normalize([
          this.hash(i, 52) - 0.5,
          this.hash(i, 53) - 0.2,
          this.hash(i, 54) - 0.5,
        ]),
        spin: 0.5 + this.hash(i, 55) * 0.8,
        mark: i % 2 === 0 ? 1 : 2,
      });
    }
  }

  protected override stillAt(): number {
    return 4;
  }

  protected override intro(): void {
    // The dust gathers where the cube will stand.
    for (let i = 0; i < 40; i++) {
      const angle = Math.random() * Math.PI * 2;
      const radius = 60 + Math.random() * 36;
      const life = 0.55 + Math.random() * 0.45;
      const x = 100 + Math.cos(angle) * radius;
      const y = 102 + Math.sin(angle) * radius;
      this.motes.push({
        x,
        y,
        vx: (100 - x) / life,
        vy: (102 - y) / life,
        age: 0,
        life,
        size: 0.6 + Math.random() * 1.1,
        pixel: Math.random() < 0.5,
        spin: (Math.random() - 0.5) * 6,
      });
    }
  }

  // ─── simulation ─────────────────────────────────────────────────────────

  protected step(t: number, dt: number): void {
    const near = this.nearSmooth;
    this.yaw += dt * (0.16 + near * 0.12);
    this.stepTurn(t, near);
    this.pings = this.pings.filter((at) => t - at < 2);
    for (const [key, at] of this.fires) {
      if (t - at > 1.6) this.fires.delete(key);
    }
    // Now and then a module lights on its own: work going on inside.
    if (Math.random() < dt * (0.7 + near)) this.fireRandom(t, 1);

    const rate = 5 + near * 9;
    this.spawnDebt += rate * dt;
    while (this.spawnDebt >= 1) {
      this.spawnDebt -= 1;
      this.spawn(1);
    }
    this.stepMotes(t, dt, -3, 1.1);
  }

  protected stepTurn(t: number, near: number): void {
    if (this.turn && t >= this.turn.at + this.turn.duration) {
      this.settle(this.turn);
      this.pings.push(t);
      this.fireRandom(t, 3);
      for (let i = 0; i < 7; i++) this.spawn(2.2);
      this.turn = null;
    }
    if (this.turn || t < this.nextTurnAt) return;

    // A burst of moves, then a rest to look at the result.
    if (this.burstLeft <= 0) this.burstLeft = 2 + Math.floor(Math.random() * 3);
    const previous = this.lastAxis;
    let axis = Math.floor(Math.random() * 3);
    if (axis === previous)
      axis = (axis + 1 + Math.floor(Math.random() * 2)) % 3;
    this.lastAxis = axis;
    const duration = 0.62 - near * 0.12;
    this.turn = {
      axis,
      layer: Math.floor(Math.random() * 3) - 1,
      dir: Math.random() < 0.5 ? -1 : 1,
      at: t,
      duration,
    };
    this.burstLeft--;
    this.nextTurnAt =
      t +
      duration +
      (this.burstLeft > 0 ? 0.12 : 1.9 + Math.random() * 1.8 - near * 0.9);
  }

  protected lastAxis = -1;

  protected settle(turn: Turn): void {
    const r = rotation(turn.axis, (turn.dir * Math.PI) / 2);
    for (const cubelet of this.cubelets) {
      if (cubelet.pos[turn.axis] !== turn.layer) continue;
      cubelet.pos = apply(r, cubelet.pos).map(Math.round) as Vec3;
      cubelet.rot = multiply(r, cubelet.rot).map(Math.round);
    }
  }

  protected fireRandom(t: number, count: number): void {
    for (let i = 0; i < count; i++) {
      const cube = Math.floor(Math.random() * 27);
      const face = Math.floor(Math.random() * 6);
      this.fires.set(`${cube}:${face}`, t);
    }
  }

  protected spawn(speed: number): void {
    const angle = Math.random() * Math.PI * 2;
    const radius = (26 + Math.random() * 22) * (speed > 1 ? 0.8 : 1);
    const x = 100 + Math.cos(angle) * radius;
    const y = 102 + Math.sin(angle) * radius * 0.9;
    this.motes.push({
      x,
      y,
      vx: Math.cos(angle) * 6 * speed + (Math.random() - 0.5) * 6,
      vy: Math.sin(angle) * 4 * speed + (Math.random() - 0.5) * 6,
      age: 0,
      life: 1.4 + Math.random() * 1.8,
      size: 0.5 + Math.random() * Math.random() * 1.5,
      pixel: Math.random() < 0.45,
      spin: (Math.random() - 0.5) * 4,
    });
  }

  // ─── drawing ────────────────────────────────────────────────────────────

  protected paint(t: number): void {
    const ctx = this.context;
    const near = this.nearSmooth;
    const pulse = this.heartbeat(t);
    const intro = this.reducedMotion ? 1 : this.clamp(t / 2.2, 0, 1);

    const wobble = (this.noise(t * 0.09, 3) - 0.5) * 0.5;
    const pitch =
      0.5 + (this.noise(t * 0.11, 4) - 0.5) * 0.16 + this.lean.y * 0.3;
    const yaw = this.yaw + wobble + this.lean.x * 0.7;
    this.camera = rotation(0, pitch);
    this.view = multiply(this.camera, rotation(1, yaw));

    this.light();
    this.drawMotes();

    // The light inside, under everything: the seams let it through.
    const [cx, cy] = this.project([0, 0, 0]);
    const core = intro * (this.dark ? 1 : 0.5);
    this.glow(cx, cy, 78, (0.06 + near * 0.04) * core);
    this.glow(cx, cy, 42, (0.2 + pulse * 0.08 + near * 0.06) * core);
    this.glow(cx, cy, 22, (0.5 + pulse * 0.2) * core);
    this.drawPings(t, pitch);

    const inner = this.context.createRadialGradient(cx, cy, 0, cx, cy, 44);
    const strength = (0.22 + pulse * 0.1 + near * 0.08) * core;
    inner.addColorStop(0, this.ink(strength));
    inner.addColorStop(0.5, this.ink(strength * 0.35));
    inner.addColorStop(1, this.ink(0));
    this.innerLight = inner;

    const satellites = this.satelliteStates(t, intro);
    for (const s of satellites) if (s.depth < 0) this.drawSatellite(t, s);
    this.drawCube(t, intro);
    this.innerLight = null;
    for (const s of satellites) if (s.depth >= 0) this.drawSatellite(t, s);

    ctx.globalCompositeOperation = "source-over";
  }

  protected drawPings(t: number, pitch: number): void {
    const ctx = this.context;
    const [cx, cy] = this.project([0, 0, 0]);
    for (const at of this.pings) {
      const k = (t - at) / 2;
      const eased = 1 - (1 - k) ** 3;
      const rx = 40 + eased * 56;
      ctx.strokeStyle = this.ink((1 - k) * (this.dark ? 0.26 : 0.2));
      ctx.lineWidth = 0.5;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, rx * Math.sin(pitch), 0, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  protected drawCube(t: number, intro: number): void {
    const turn = this.turn;
    const angle = turn
      ? turn.dir *
        (Math.PI / 2) *
        this.easeOutBack(this.clamp((t - turn.at) / turn.duration, 0, 1), 0.9)
      : 0;
    const spin = turn ? rotation(turn.axis, angle) : IDENTITY;

    // Back to front. While a layer turns, the cube is three slabs along its
    // axis, painted farthest first, so a turning slab never cuts into the
    // one behind it.
    const axisDepth = turn
      ? apply(this.view, unitVector(turn.axis))[2] >= 0
        ? 1
        : -1
      : 0;
    const order = this.cubelets
      .map((cubelet, index) => {
        const moving = turn != null && cubelet.pos[turn.axis] === turn.layer;
        const center = moving ? apply(spin, cubelet.pos) : cubelet.pos;
        const depth = apply(this.view, center)[2];
        const slab = turn ? cubelet.pos[turn.axis] * axisDepth : 0;
        return { cubelet, index, moving, depth, slab };
      })
      .sort((a, b) => a.slab - b.slab || a.depth - b.depth);

    for (const item of order) {
      const { cubelet, index, moving } = item;
      const arrive = this.reducedMotion
        ? 1
        : this.clamp((t - cubelet.delay) / 0.85, 0, 1);
      if (arrive <= 0) continue;
      const land = this.easeOutBack(arrive, 1.2);
      const rot = moving ? multiply(spin, cubelet.rot) : cubelet.rot;
      let center: Vec3 = moving ? apply(spin, cubelet.pos) : cubelet.pos;
      if (land < 1) {
        const out = (1 - land) * 3.4;
        center = [
          center[0] + cubelet.from[0] * out,
          center[1] + cubelet.from[1] * out,
          center[2] + cubelet.from[2] * out,
        ];
      }
      // A face is on the outside when it points away from the cube along
      // the axis its module sits on; a turn moves both together, so the
      // sides opened by the cut stay inside, plain and dim.
      const faces = this.cubeFaces(center, rot, HALF, (face) => ({
        outer:
          Math.round(
            dot(
              apply(cubelet.rot, unitVector(face >> 1, face & 1 ? 1 : -1)),
              cubelet.pos,
            ),
          ) === 1,
        mark: cubelet.marks[face],
        key: `${index}:${face}`,
      }));
      this.context.globalAlpha = Math.min(1, arrive * 1.6) * intro ** 0.3;
      for (const face of faces) this.drawFace(t, face, 1);
      this.context.globalAlpha = 1;
    }
  }

  /**
   * The faces of one cube that look at the camera, projected and lit.
   */
  protected cubeFaces(
    center: Vec3,
    rot: Mat3,
    half: number,
    describe: (
      face: number,
      normal: Vec3,
    ) => { outer: boolean; mark: number; key?: string },
  ): Face[] {
    const faces: Face[] = [];
    for (let face = 0; face < 6; face++) {
      const axis = face >> 1;
      const sign = face & 1 ? 1 : -1;
      const localNormal = unitVector(axis, sign);
      const normal = apply(rot, localNormal);
      const viewNormal = apply(this.view, normal);
      const faceCenter = add(center, scaleVec(normal, half));
      const viewCenter = apply(this.view, faceCenter);
      const toCamera: Vec3 = [
        -viewCenter[0],
        -viewCenter[1],
        FOCAL - viewCenter[2],
      ];
      if (dot(viewNormal, toCamera) <= 0) continue;

      const j = (axis + 1) % 3;
      const k = (axis + 2) % 3;
      const quad = [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ].map(([u, v]) => {
        const local: Vec3 = [0, 0, 0];
        local[axis] = sign * half;
        local[j] = u * half;
        local[k] = v * half * sign;
        return this.project(add(center, apply(rot, local)));
      });
      const lit = Math.max(0, dot(viewNormal, LIGHT));
      faces.push({ quad, lit, ...describe(face, normal) });
    }
    return faces;
  }

  protected drawFace(t: number, face: Face, weight: number): void {
    const ctx = this.context;
    const dark = this.dark;
    const { quad, lit } = face;
    const path = new Path2D();
    path.moveTo(quad[0][0], quad[0][1]);
    for (const [x, y] of quad.slice(1)) path.lineTo(x, y);
    path.closePath();

    this.occlude(path, face.outer ? 0.94 : 0.9);
    this.light();

    // Glass: lit along one diagonal, falling off across the face.
    const surface = ctx.createLinearGradient(
      quad[0][0],
      quad[0][1],
      quad[2][0],
      quad[2][1],
    );
    const tone = face.outer ? 1 : 0.35;
    if (dark) {
      surface.addColorStop(0, this.ink((0.05 + lit * 0.26) * tone));
      surface.addColorStop(1, this.ink((0.02 + lit * 0.09) * tone));
    } else {
      surface.addColorStop(0, this.ink((0.03 + (1 - lit) * 0.1) * tone));
      surface.addColorStop(1, this.ink((0.07 + (1 - lit) * 0.2) * tone));
    }
    ctx.fillStyle = surface;
    ctx.fill(path);
    if (this.innerLight && this.dark) {
      ctx.fillStyle = this.innerLight;
      ctx.fill(path);
    }

    ctx.lineJoin = "round";
    ctx.strokeStyle = this.ink(
      (dark ? 0.3 + lit * 0.5 : 0.5 + (1 - lit) * 0.3) * (face.outer ? 1 : 0.5),
    );
    ctx.lineWidth = 0.55 * weight;
    ctx.stroke(path);
    if (!face.outer) return;

    // The sticker, and the module's mark on it.
    const at = (u: number, v: number): [number, number] => [
      quad[0][0] +
        (quad[1][0] - quad[0][0]) * u +
        (quad[3][0] - quad[0][0]) * v,
      quad[0][1] +
        (quad[1][1] - quad[0][1]) * u +
        (quad[3][1] - quad[0][1]) * v,
    ];
    const inset = 0.17;
    const sticker = new Path2D();
    const corners = [
      at(inset, inset),
      at(1 - inset, inset),
      at(1 - inset, 1 - inset),
      at(inset, 1 - inset),
    ];
    sticker.moveTo(corners[0][0], corners[0][1]);
    for (const [x, y] of corners.slice(1)) sticker.lineTo(x, y);
    sticker.closePath();

    const fired = face.key ? this.fires.get(face.key) : undefined;
    if (fired !== undefined) {
      const k = this.clamp((t - fired) / 1.6, 0, 1);
      const flash = Math.min(1, k * 10) * (1 - k) ** 2;
      ctx.fillStyle = this.ink(flash * (dark ? 0.55 : 0.4));
      ctx.fill(sticker);
      const [mx, my] = at(0.5, 0.5);
      this.glow(mx, my, 9, flash * (dark ? 0.45 : 0.25));
    }
    ctx.strokeStyle = this.ink(dark ? 0.14 + lit * 0.3 : 0.22 + lit * 0.12);
    ctx.lineWidth = 0.4 * weight;
    ctx.stroke(sticker);

    if (face.mark === 0) return;
    ctx.strokeStyle = this.ink(dark ? 0.4 + lit * 0.4 : 0.55);
    ctx.fillStyle = this.ink(dark ? 0.6 + lit * 0.35 : 0.7);
    ctx.lineWidth = 0.42 * weight;
    if (face.mark === 1) {
      // A node: one module, one port.
      const [x, y] = at(0.5, 0.5);
      ctx.beginPath();
      ctx.arc(x, y, 0.95 * weight, 0, Math.PI * 2);
      ctx.fill();
    } else if (face.mark === 2) {
      // A trace with a 45 degree bend, ending on a node, as Lore's wings.
      const trace = [at(0.3, 0.32), at(0.52, 0.32), at(0.7, 0.55)];
      ctx.beginPath();
      ctx.moveTo(trace[0][0], trace[0][1]);
      for (const [x, y] of trace.slice(1)) ctx.lineTo(x, y);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(trace[2][0], trace[2][1], 0.8 * weight, 0, Math.PI * 2);
      ctx.fill();
    } else {
      // Two bars: a module that composes two others.
      for (const v of [0.42, 0.58]) {
        const [x1, y1] = at(0.32, v);
        const [x2, y2] = at(0.68, v);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      }
    }
  }

  protected satelliteStates(t: number, intro: number): SatelliteState[] {
    const grow =
      (this.reducedMotion
        ? 1
        : this.easeOutBack(this.clamp((t - 1.3) / 1.2, 0, 1), 1.1)) *
      intro ** 0.2;
    if (grow <= 0.001) return [];
    return this.satellites.map((s) => {
      const angle = s.phase + t * s.speed;
      const center = this.orbit(s, angle, grow);
      return { s, center, depth: center[2], angle, grow };
    });
  }

  /**
   * Where a module flies at `angle` of its orbit, in camera space: orbits
   * are tilted rings around the cube, independent of its spin, seen through
   * the same camera.
   */
  protected orbit(s: Satellite, angle: number, grow: number): Vec3 {
    const r = s.radius * grow;
    let p: Vec3 = [Math.cos(angle) * r, 0, Math.sin(angle) * r];
    p = apply(rotation(0, s.incline), p);
    p = apply(rotation(1, s.node), p);
    p[1] += Math.sin(angle * 2 + s.phase) * 0.12;
    return apply(this.camera, p);
  }

  protected drawSatellite(t: number, state: SatelliteState): void {
    const ctx = this.context;
    const { s, angle, grow } = state;

    // The arc it has just flown, fading behind it.
    const steps = 16;
    const sweep = 0.95 * Math.sign(s.speed);
    let previous = this.projectCamera(this.orbit(s, angle - sweep, grow));
    ctx.lineWidth = 0.45;
    for (let i = 1; i <= steps; i++) {
      const point = this.projectCamera(
        this.orbit(s, angle - sweep * (1 - i / steps), grow),
      );
      ctx.strokeStyle = this.ink((i / steps) ** 2 * (this.dark ? 0.34 : 0.3));
      ctx.beginPath();
      ctx.moveTo(previous[0], previous[1]);
      ctx.lineTo(point[0], point[1]);
      ctx.stroke();
      previous = point;
    }

    // Spun on its own axis, in camera space: undo the view so cubeFaces,
    // which projects through it, lands the cube where the orbit put it.
    const rot = multiply(
      transpose(this.view),
      axisAngle(s.spinAxis, t * s.spin + s.phase),
    );
    const center = apply(transpose(this.view), state.center);
    const [px, py] = this.projectCamera(state.center);
    this.glow(px, py, 12, this.dark ? 0.16 : 0.08);
    const faces = this.cubeFaces(center, rot, s.size, (face) => ({
      outer: true,
      mark: face % 2 === 0 ? s.mark : 0,
    }));
    for (const face of faces) this.drawFace(t, face, 0.8);
  }

  protected project(p: Vec3): [number, number] {
    return this.projectCamera(apply(this.view, p));
  }

  protected projectCamera(v: Vec3): [number, number] {
    const persp = FOCAL / (FOCAL - v[2]);
    return [100 + v[0] * UNIT * persp, 102 - v[1] * UNIT * persp];
  }
}

// ─── linear algebra ───────────────────────────────────────────────────────

function rotation(axis: number, angle: number): Mat3 {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  if (axis === 0) return [1, 0, 0, 0, c, -s, 0, s, c];
  if (axis === 1) return [c, 0, s, 0, 1, 0, -s, 0, c];
  return [c, -s, 0, s, c, 0, 0, 0, 1];
}

function axisAngle(axis: Vec3, angle: number): Mat3 {
  const [x, y, z] = axis;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const k = 1 - c;
  return [
    c + x * x * k,
    x * y * k - z * s,
    x * z * k + y * s,
    y * x * k + z * s,
    c + y * y * k,
    y * z * k - x * s,
    z * x * k - y * s,
    z * y * k + x * s,
    c + z * z * k,
  ];
}

function multiply(a: Mat3, b: Mat3): Mat3 {
  const out: Mat3 = [];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      out.push(
        a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c],
      );
    }
  }
  return out;
}

function transpose(m: Mat3): Mat3 {
  return [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
}

function apply(m: Mat3, v: Vec3): Vec3 {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

function unitVector(axis: number, sign = 1): Vec3 {
  const v: Vec3 = [0, 0, 0];
  v[axis] = sign;
  return v;
}

function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function scaleVec(v: Vec3, k: number): Vec3 {
  return [v[0] * k, v[1] * k, v[2] * k];
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function normalize(v: Vec3): Vec3 {
  const length = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / length, v[1] / length, v[2] / length];
}
