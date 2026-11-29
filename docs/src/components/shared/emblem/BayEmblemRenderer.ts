import { EmblemRenderer } from "./EmblemRenderer.ts";

interface FarBoat {
  /** Where it starts, 0..1 across the horizon. */
  start: number;
  /** Horizon widths a second. */
  speed: number;
  size: number;
  seed: number;
}

/** The horizon, and how far the water runs toward the viewer. */
const HORIZON = 112;
const DEPTH = 72;
/** The row of water the lead boat floats on, 0 at the horizon, 1 in front. */
const BOAT_ROW = 0.46;
const BOAT_X = 101;

/**
 * Draws Alepha Bay's emblem on a `<canvas>`: a sloop riding at anchor in a
 * calm bay, two more sailing along the horizon past a harbour light.
 *
 * Built like Lore's fairy, from the same rules (see `EmblemRenderer`): one
 * ink, additive light on dark, thin strokes, and a simulation rather than a
 * loop. The water is a surface, not a stripe: contour lines in perspective,
 * each broken where the light does not catch it, and the boat floats IN it.
 * Its hull is cut by the surface it rides, so the part below is seen faintly
 * through the water; it heaves and rolls with the waves under it; and its
 * reflection is torn into strips by the ripples. The sails belly with the
 * gusts, the pennant streams with them, and the stern lantern beats like
 * the fairy's core, laying a path of glitter on the water.
 */
export class BayEmblemRenderer extends EmblemRenderer {
  protected readonly far: FarBoat[] = [
    { start: 0.16, speed: 0.006, size: 1, seed: 1 },
    { start: 0.74, speed: -0.0045, size: 0.78, seed: 2 },
  ];

  protected heave = 0;
  protected roll = 0;
  protected surge = 0;
  protected gust = 0.5;
  protected pings: number[] = [];
  protected nextPingAt = 1.8;

  protected override stillAt(): number {
    return 5;
  }

  // ─── simulation ─────────────────────────────────────────────────────────

  protected step(t: number, dt: number): void {
    const near = this.nearSmooth;

    // The boat rides the surface under it: heave from the water's height
    // under the keel, roll from its slope between bow and stern.
    const row = BOAT_ROW;
    const under = this.wave(BOAT_X, row, t);
    const slope =
      (this.wave(BOAT_X + 30, row, t) - this.wave(BOAT_X - 30, row, t)) / 60;
    const heaveTarget = under * 0.8;
    const rollTarget =
      Math.atan(slope) * 1.4 +
      (this.noise(t * 0.25, 5) - 0.5) * 0.05 +
      this.lean.x * 0.035;
    const k = Math.min(1, dt * 3.2);
    this.heave += (heaveTarget - this.heave) * k;
    this.roll += (rollTarget - this.roll) * k;
    this.surge += ((this.noise(t * 0.07, 6) - 0.5) * 7 - this.surge) * k;

    const gustTarget =
      this.clamp((this.noise(t * 0.3, 7) - 0.2) * 1.3, 0.15, 1) * 0.8 +
      near * 0.25;
    this.gust += (gustTarget - this.gust) * Math.min(1, dt * 1.6);

    if (t >= this.nextPingAt) {
      this.pings.push(t);
      this.nextPingAt = t + 3.4 + Math.random() * 3;
    }
    this.pings = this.pings.filter((at) => t - at < 2.6);

    // Fireflies over the water, and spray off the bow when it dips.
    const rate = 3.5 + near * 6;
    this.spawnDebt += rate * dt;
    while (this.spawnDebt >= 1) {
      this.spawnDebt -= 1;
      this.spawnFirefly();
    }
    if (slope > 0.035 && Math.random() < dt * 14) this.spawnSpray();
    this.stepMotes(t, dt, -2.5, 0.8);
  }

  protected spawnFirefly(): void {
    const x = 30 + Math.random() * 140;
    const y = 40 + Math.random() * 74;
    this.motes.push({
      x,
      y,
      vx: 3 + Math.random() * 4,
      vy: (Math.random() - 0.6) * 3,
      age: 0,
      life: 1.6 + Math.random() * 2.2,
      size: 0.45 + Math.random() * Math.random() * 1.3,
      pixel: Math.random() < 0.3,
      spin: (Math.random() - 0.5) * 4,
    });
  }

  protected spawnSpray(): void {
    const bow = this.toWorld(45, -4);
    this.motes.push({
      x: bow[0] + (Math.random() - 0.5) * 4,
      y: bow[1],
      vx: 6 + Math.random() * 8,
      vy: -8 - Math.random() * 8,
      age: 0,
      life: 0.7 + Math.random() * 0.7,
      size: 0.4 + Math.random() * 0.8,
      pixel: Math.random() < 0.5,
      spin: (Math.random() - 0.5) * 6,
    });
  }

  // ─── the water ──────────────────────────────────────────────────────────

  /**
   * The screen height of a row of water, `z` from 0 at the horizon to 1 in
   * front: rows bunch up toward the horizon, as a plane in perspective does.
   */
  protected rowY(z: number): number {
    return HORIZON + z ** 1.45 * DEPTH;
  }

  /**
   * How far the surface is lifted at `x` on row `z`: two travelling swells
   * and a breath of noise, larger and longer the nearer the row.
   */
  protected wave(x: number, z: number, t: number): number {
    const amplitude = 0.25 + z * 2.6;
    const k = 0.075 / (0.35 + z);
    const swell =
      Math.sin(x * k - t * 0.9 + z * 9) * 0.55 +
      Math.sin(x * k * 1.9 + t * 0.62 + z * 4) * 0.25;
    const chop = (this.noise(x * 0.04 + t * 0.25, 20 + z * 13) - 0.5) * 0.7;
    return (swell + chop) * amplitude;
  }

  protected surfaceAt(x: number, z: number, t: number): number {
    return this.rowY(z) + this.wave(x, z, t);
  }

  /**
   * One contour of water: a line across the bay, broken wherever the light
   * does not catch it, fading toward both ends.
   */
  protected drawRow(t: number, z: number, reach: number): void {
    const ctx = this.context;
    const half = (34 + z * 70) * reach;
    if (half < 1) return;
    const left = 100 - half;
    const right = 100 + half;
    const gradient = ctx.createLinearGradient(left, 0, right, 0);
    const peak = (this.dark ? 0.16 : 0.2) + z * (this.dark ? 0.3 : 0.28);
    gradient.addColorStop(0, this.ink(0));
    gradient.addColorStop(0.3, this.ink(peak * 0.8));
    gradient.addColorStop(0.5, this.ink(peak));
    gradient.addColorStop(0.7, this.ink(peak * 0.8));
    gradient.addColorStop(1, this.ink(0));
    ctx.strokeStyle = gradient;
    ctx.lineWidth = 0.35 + z * 0.45;
    ctx.lineCap = "round";

    const step = 2;
    const salt = z * 97;
    ctx.beginPath();
    let drawing = false;
    for (let x = left; x <= right; x += step) {
      const lit =
        this.noise(x * (0.05 - z * 0.025) + t * 0.18 + salt, 60 + salt) > 0.4;
      const y = this.surfaceAt(x, z, t);
      if (lit && !drawing) ctx.moveTo(x, y);
      else if (lit) ctx.lineTo(x, y);
      drawing = lit;
    }
    ctx.stroke();
  }

  protected rows(): number[] {
    const rows: number[] = [];
    for (let i = 1; i <= 11; i++) rows.push(i / 11);
    return rows;
  }

  // ─── drawing ────────────────────────────────────────────────────────────

  protected paint(t: number): void {
    const ctx = this.context;
    const near = this.nearSmooth;
    const pulse = this.heartbeat(t);
    const reach = this.reducedMotion
      ? 1
      : this.easeOutBack(this.clamp(t / 1.4, 0, 1), 0.8);
    const rise = this.reducedMotion ? 1 : this.clamp((t - 0.35) / 1.1, 0, 1);
    const unfurl = this.reducedMotion
      ? 1
      : this.easeOutBack(this.clamp((t - 0.9) / 1.0, 0, 1));

    this.light();
    this.drawSky(near, rise);
    this.drawMotes();
    this.drawHorizon(t, reach);

    for (const z of this.rows()) {
      if (z < BOAT_ROW) this.drawRow(t, z, reach);
    }

    if (rise > 0) {
      // The boat sinks into place, as if just set down on the water.
      const settle = (1 - this.easeOutBack(rise, 1.2)) * 14;
      ctx.save();
      ctx.globalAlpha = Math.min(1, rise * 1.5);
      this.drawReflection(t, unfurl, settle);
      this.drawGlitter(t, pulse);
      this.drawBoatInWater(t, unfurl, pulse, settle);
      ctx.restore();
    }

    for (const z of this.rows()) {
      if (z >= BOAT_ROW) this.drawRow(t, z, reach);
    }
    ctx.globalCompositeOperation = "source-over";
  }

  protected drawSky(near: number, rise: number): void {
    // A low moonlit haze over the water, where the bay meets the sky.
    const strength = rise * (this.dark ? 1 : 0.5);
    const ctx = this.context;
    ctx.save();
    ctx.translate(100, HORIZON);
    ctx.scale(1, 0.62);
    const haze = ctx.createRadialGradient(0, 0, 0, 0, 0, 94);
    haze.addColorStop(0, this.ink((0.12 + near * 0.05) * strength));
    haze.addColorStop(0.5, this.ink(0.04 * strength));
    haze.addColorStop(1, this.ink(0));
    ctx.fillStyle = haze;
    ctx.beginPath();
    ctx.arc(0, 0, 94, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  protected drawHorizon(t: number, reach: number): void {
    const ctx = this.context;
    const half = 88 * reach;
    const gradient = ctx.createLinearGradient(100 - half, 0, 100 + half, 0);
    gradient.addColorStop(0, this.ink(0));
    gradient.addColorStop(0.25, this.ink(this.dark ? 0.28 : 0.3));
    gradient.addColorStop(0.75, this.ink(this.dark ? 0.28 : 0.3));
    gradient.addColorStop(1, this.ink(0));
    ctx.strokeStyle = gradient;
    ctx.lineWidth = 0.5;
    ctx.beginPath();
    ctx.moveTo(100 - half, HORIZON);
    ctx.lineTo(100 + half, HORIZON);
    ctx.stroke();

    for (const boat of this.far) this.drawFarBoat(t, boat, reach);
    this.drawBeacon(t, reach);
  }

  /**
   * A boat far out, sailing along the horizon: only its sails clear the
   * water's curve, and it fades in and out at both ends of the bay.
   */
  protected drawFarBoat(t: number, boat: FarBoat, reach: number): void {
    const ctx = this.context;
    const along = this.fract(boat.start + t * boat.speed);
    const x = 22 + along * 156;
    const edge = Math.min(along, 1 - along);
    const fade = this.clamp(edge / 0.14, 0, 1) * reach;
    if (fade <= 0.01) return;
    const bob = (this.noise(t * 0.4, 30 + boat.seed) - 0.5) * 0.8;
    const s = boat.size;
    const facing = boat.speed >= 0 ? 1 : -1;
    const y = HORIZON + 0.6 + bob;

    ctx.save();
    ctx.translate(x, y);
    ctx.scale(facing * s, s);
    const main = new Path2D();
    main.moveTo(0, -1);
    main.lineTo(0, -15);
    main.quadraticCurveTo(-3.4, -7, -6.4, -1.2);
    main.closePath();
    const jib = new Path2D();
    jib.moveTo(1, -13.4);
    jib.quadraticCurveTo(4.6, -6, 6.2, -1.2);
    jib.lineTo(1, -1.2);
    jib.closePath();
    for (const sail of [main, jib]) {
      this.occlude(sail, 0.85 * fade);
      this.light();
      ctx.fillStyle = this.ink((this.dark ? 0.2 : 0.12) * fade);
      ctx.fill(sail);
      ctx.strokeStyle = this.ink((this.dark ? 0.55 : 0.6) * fade);
      ctx.lineWidth = 0.45 / s;
      ctx.stroke(sail);
    }
    ctx.strokeStyle = this.ink((this.dark ? 0.5 : 0.55) * fade);
    ctx.lineWidth = 0.7 / s;
    ctx.beginPath();
    ctx.moveTo(-7, 0);
    ctx.quadraticCurveTo(0, 1.6, 7.6, -0.4);
    ctx.stroke();
    ctx.restore();
  }

  /**
   * The harbour light at the mouth of the bay: it beats, and each beat
   * spreads a ring flat on the water.
   */
  protected drawBeacon(t: number, reach: number): void {
    const ctx = this.context;
    const x = 160;
    const y = HORIZON - 1.4;
    const beat = this.heartbeat(t + 0.6);
    ctx.strokeStyle = this.ink((this.dark ? 0.5 : 0.55) * reach);
    ctx.lineWidth = 0.55;
    ctx.beginPath();
    ctx.moveTo(x, HORIZON);
    ctx.lineTo(x, y - 4.6);
    ctx.stroke();
    this.glow(x, y - 5.4, 7 + beat * 3, (0.32 + beat * 0.4) * reach);
    for (const at of this.pings) {
      const k = (t - at) / 2.6;
      const eased = 1 - (1 - k) ** 3;
      ctx.strokeStyle = this.ink((1 - k) * (this.dark ? 0.24 : 0.2) * reach);
      ctx.lineWidth = 0.45;
      ctx.beginPath();
      ctx.ellipse(
        x,
        HORIZON + 1,
        4 + eased * 30,
        0.8 + eased * 3.6,
        0,
        0,
        Math.PI * 2,
      );
      ctx.stroke();
    }
  }

  /** From the boat's own frame (origin on its waterline) to the canvas. */
  protected toWorld(x: number, y: number, settle = 0): [number, number] {
    const bx = BOAT_X + this.surge;
    const by = this.rowY(BOAT_ROW) + this.heave + settle;
    const c = Math.cos(this.roll);
    const s = Math.sin(this.roll);
    return [bx + x * c - y * s, by + x * s + y * c];
  }

  protected boatTransform(settle: number): void {
    const ctx = this.context;
    ctx.translate(
      BOAT_X + this.surge,
      this.rowY(BOAT_ROW) + this.heave + settle,
    );
    ctx.rotate(this.roll);
  }

  /**
   * The water's surface along the boat, as a path closing over the sky
   * (`above`) or under the sea (`below`), for clipping.
   */
  protected surfaceClip(t: number, above: boolean): Path2D {
    const path = new Path2D();
    const from = 30;
    const to = 175;
    path.moveTo(from, above ? 0 : 200);
    for (let x = from; x <= to; x += 3) {
      path.lineTo(x, this.surfaceAt(x, BOAT_ROW, t));
    }
    path.lineTo(to, above ? 0 : 200);
    path.closePath();
    return path;
  }

  protected drawBoatInWater(
    t: number,
    unfurl: number,
    pulse: number,
    settle: number,
  ): void {
    const ctx = this.context;

    // Below the surface: the hull, seen faintly through the water.
    ctx.save();
    ctx.clip(this.surfaceClip(t, false));
    this.boatTransform(settle);
    const hull = this.hullPath();
    this.occlude(hull, 0.55);
    this.light();
    const deep = ctx.createLinearGradient(0, 0, 0, 12);
    deep.addColorStop(0, this.ink(this.dark ? 0.16 : 0.12));
    deep.addColorStop(1, this.ink(0));
    ctx.fillStyle = deep;
    ctx.fill(hull);
    ctx.strokeStyle = deep;
    ctx.lineWidth = 0.5;
    ctx.stroke(hull);
    ctx.restore();

    // Above it: the whole boat.
    ctx.save();
    ctx.clip(this.surfaceClip(t, true));
    this.boatTransform(settle);
    this.drawBoat(t, unfurl, pulse, true);
    ctx.restore();

    // Where hull meets water: the waterline, bright, and the bow wave.
    ctx.save();
    ctx.lineCap = "round";
    const left = this.toWorld(-44, 0, settle)[0];
    const right = this.toWorld(47, 0, settle)[0];
    ctx.strokeStyle = this.ink(this.dark ? 0.55 : 0.5);
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    for (let x = left; x <= right; x += 2) {
      const y = this.surfaceAt(x, BOAT_ROW, t);
      if (x === left) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    const swash = this.noise(t * 0.8, 8);
    for (const [from, to, lift, alpha] of [
      [right - 4, right + 13, 2.2, 0.5],
      [right + 2, right + 22, 1, 0.28],
      [left - 14, left + 2, 1.2, 0.3],
    ]) {
      ctx.strokeStyle = this.ink(alpha * (0.6 + swash * 0.6));
      ctx.lineWidth = 0.55;
      ctx.beginPath();
      for (let x = from; x <= to; x += 1.5) {
        const k = (x - from) / (to - from);
        const y =
          this.surfaceAt(x, BOAT_ROW, t) - Math.sin(k * Math.PI) * lift * swash;
        if (x === from) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  /**
   * The boat mirrored in the water under it, torn into strips that each
   * ripple their own way, and fading with depth.
   */
  protected drawReflection(t: number, unfurl: number, settle: number): void {
    const ctx = this.context;
    const top = this.rowY(BOAT_ROW) + 1;
    const strips = 12;
    const height = 4.2;
    for (let i = 0; i < strips; i++) {
      const y = top + i * height;
      const shift =
        Math.sin(i * 1.7 + t * 1.8) * (0.5 + i * 0.22) +
        (this.noise(t * 0.9 + i * 3.1, 70) - 0.5) * (0.6 + i * 0.3);
      ctx.save();
      ctx.beginPath();
      ctx.rect(20, y, 160, height + 0.3);
      ctx.clip();
      ctx.globalAlpha *= (1 - i / strips) ** 1.6 * (this.dark ? 0.32 : 0.26);
      ctx.translate(shift, 0);
      ctx.translate(BOAT_X + this.surge, top + this.heave * 0.6 + settle);
      ctx.rotate(-this.roll);
      ctx.scale(1, -0.82);
      this.drawBoat(t, unfurl, 0, false);
      ctx.restore();
    }
  }

  /**
   * The lantern's light on the water: short flecks under it, flickering,
   * spreading wider and sparser toward the viewer.
   */
  protected drawGlitter(t: number, pulse: number): void {
    const ctx = this.context;
    const [lx] = this.toWorld(-41, -20);
    const top = this.rowY(BOAT_ROW) + 3;
    ctx.lineCap = "round";
    for (let i = 0; i < 16; i++) {
      const z = BOAT_ROW + (i / 16) * (1 - BOAT_ROW);
      const y = this.rowY(z) + this.wave(lx, z, t) * 0.6 + 2;
      if (y < top) continue;
      const flicker = this.noise(t * 2.4 + i * 5.3, 80);
      if (flicker < 0.42) continue;
      const k = i / 16;
      const width = 1.5 + k * 6 + flicker * 2;
      const offset = (this.noise(t * 0.7 + i * 2.2, 81) - 0.5) * (2 + k * 7);
      ctx.strokeStyle = this.ink(
        (flicker - 0.42) *
          (1 - k) *
          (this.dark ? 1.1 : 0.8) *
          (0.8 + pulse * 0.3),
      );
      ctx.lineWidth = 0.5 + k * 0.35;
      ctx.beginPath();
      ctx.moveTo(lx + offset - width / 2, y);
      ctx.lineTo(lx + offset + width / 2, y);
      ctx.stroke();
    }
  }

  protected hullPath(): Path2D {
    const hull = new Path2D();
    hull.moveTo(-44, -8);
    // The sheer: a long sweep from the transom, rising to the bow.
    hull.bezierCurveTo(-18, -5.4, 20, -6.4, 47.5, -12.5);
    // The stem, raked, curving into the forefoot.
    hull.bezierCurveTo(44, -4, 38, 4, 28, 7.6);
    // The keel line back to the counter.
    hull.bezierCurveTo(10, 11, -22, 10, -36, 4.6);
    hull.lineTo(-44.6, -1);
    hull.closePath();
    return hull;
  }

  /**
   * The sloop in its own frame: origin on the waterline amidships, bow to
   * the right, y down. `detailed` false is the reflection's: surfaces only.
   */
  protected drawBoat(
    t: number,
    unfurl: number,
    pulse: number,
    detailed: boolean,
  ): void {
    const ctx = this.context;
    const dark = this.dark;
    const gust = this.gust;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";

    // Standing rigging, behind the sails.
    if (detailed) {
      ctx.strokeStyle = this.ink(dark ? 0.3 : 0.35);
      ctx.lineWidth = 0.4;
      ctx.beginPath();
      ctx.moveTo(2, -100);
      ctx.lineTo(47, -12.4);
      ctx.moveTo(2, -100);
      ctx.lineTo(-43.4, -8.6);
      ctx.stroke();
    }

    if (unfurl > 0.001) {
      ctx.save();
      // The sails are hoisted: they unroll up from the boom.
      ctx.translate(0, -17);
      ctx.scale(1, unfurl);
      ctx.translate(0, 17);
      this.drawSail(t, this.mainsail(gust), "main", detailed);
      this.drawSail(t, this.jib(gust), "jib", detailed);
      ctx.restore();
    }

    // Spars: mast and boom.
    ctx.strokeStyle = this.ink(dark ? 0.85 : 0.8);
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(2, -7);
    ctx.lineTo(2, -101);
    ctx.stroke();
    ctx.lineWidth = 0.95;
    ctx.beginPath();
    ctx.moveTo(2, -17);
    ctx.lineTo(-39, -15.6);
    ctx.stroke();

    // The deckhouse.
    const house = new Path2D();
    house.moveTo(-27, -6.6);
    house.lineTo(-25, -12.6);
    house.quadraticCurveTo(-15, -14, -5, -12.8);
    house.lineTo(-3.6, -6.2);
    house.closePath();
    this.occlude(house, 0.9);
    this.light();
    ctx.fillStyle = this.ink(dark ? 0.14 : 0.1);
    ctx.fill(house);
    ctx.strokeStyle = this.ink(dark ? 0.6 : 0.65);
    ctx.lineWidth = 0.5;
    ctx.stroke(house);

    // The hull: lit along its topsides, darkening to the waterline.
    const hull = this.hullPath();
    this.occlude(hull, 0.95);
    this.light();
    const side = ctx.createLinearGradient(0, -12, 0, 6);
    side.addColorStop(0, this.ink(dark ? 0.34 : 0.1));
    side.addColorStop(1, this.ink(dark ? 0.06 : 0.28));
    ctx.fillStyle = side;
    ctx.fill(hull);
    ctx.strokeStyle = this.ink(dark ? 0.85 : 0.8);
    ctx.lineWidth = 0.75;
    ctx.stroke(hull);
    if (!detailed) return;

    // A rubbing strake along the topsides, and the portlights.
    ctx.strokeStyle = this.ink(dark ? 0.4 : 0.4);
    ctx.lineWidth = 0.4;
    ctx.beginPath();
    ctx.moveTo(-43, -4.6);
    ctx.bezierCurveTo(-18, -2.2, 20, -3.2, 45.4, -9);
    ctx.stroke();
    for (const x of [-20, -13, -6]) {
      ctx.beginPath();
      ctx.arc(x, -9.6, 0.75, 0, Math.PI * 2);
      ctx.fillStyle = this.ink(dark ? 0.75 : 0.6);
      ctx.fill();
    }

    // The pennant at the masthead, streaming with the wind.
    ctx.strokeStyle = this.ink(dark ? 0.7 : 0.7);
    ctx.lineWidth = 0.45;
    ctx.beginPath();
    ctx.moveTo(2, -101);
    for (let i = 1; i <= 8; i++) {
      const k = i / 8;
      const flutter =
        Math.sin(t * 7 - k * 5) * k * (0.8 + gust * 0.8) +
        (this.noise(t * 2 + k, 90) - 0.5) * k * 1.4;
      ctx.lineTo(2 - k * (8 + gust * 5), -101 + k * 1.2 + flutter);
    }
    ctx.stroke();

    // The stern lantern, beating like the fairy's core.
    ctx.strokeStyle = this.ink(dark ? 0.7 : 0.7);
    ctx.lineWidth = 0.55;
    ctx.beginPath();
    ctx.moveTo(-41, -7.6);
    ctx.lineTo(-41, -17.6);
    ctx.stroke();
    const near = this.nearSmooth;
    this.glow(
      -41,
      -19.6,
      15 + pulse * 3,
      (dark ? 0.28 : 0.14) + pulse * 0.12 + near * 0.08,
    );
    this.glow(-41, -19.6, 4.4, dark ? 0.9 : 0.65);
    ctx.strokeStyle = this.ink(dark ? 0.85 : 0.75);
    ctx.lineWidth = 0.45;
    ctx.strokeRect(-42.6, -21.6, 3.2, 4);
  }

  protected mainsail(gust: number): Path2D {
    const belly = 6 + gust * 7;
    const sail = new Path2D();
    sail.moveTo(0.6, -95);
    sail.lineTo(0.6, -18.4);
    sail.lineTo(-37.6, -17);
    sail.bezierCurveTo(-30 - belly, -44, -12 - belly * 0.7, -76, 0.6, -95);
    sail.closePath();
    return sail;
  }

  protected jib(gust: number): Path2D {
    const belly = 4 + gust * 6;
    const sail = new Path2D();
    sail.moveTo(4.4, -88);
    sail.bezierCurveTo(18, -64, 30, -40, 41.6, -15.4);
    sail.lineTo(6.6, -17.4);
    sail.bezierCurveTo(9 + belly, -40, 8 + belly * 0.5, -66, 4.4, -88);
    sail.closePath();
    return sail;
  }

  /**
   * A sail as Lore draws a wing: lit along its luff, thinning toward the
   * leech, with seams across it and, on the main, circuit traces for veins
   * with a signal now and then running out along them.
   */
  protected drawSail(
    t: number,
    sail: Path2D,
    which: "main" | "jib",
    detailed: boolean,
  ): void {
    const ctx = this.context;
    const dark = this.dark;
    this.occlude(sail, detailed ? 0.88 : 0.6);
    this.light();
    const luffX = which === "main" ? 0 : 6;
    const leechX = which === "main" ? -40 : 40;
    const membrane = ctx.createLinearGradient(luffX, -60, leechX, -40);
    membrane.addColorStop(0, this.ink(dark ? 0.42 : 0.2));
    membrane.addColorStop(0.55, this.ink(dark ? 0.15 : 0.08));
    membrane.addColorStop(1, this.ink(dark ? 0.04 : 0.03));
    ctx.fillStyle = membrane;
    ctx.fill(sail);
    const sheen = ctx.createLinearGradient(0, -95, 0, -17);
    sheen.addColorStop(0, this.ink(dark ? 0.12 : 0.05));
    sheen.addColorStop(0.5, this.ink(0));
    ctx.fillStyle = sheen;
    ctx.fill(sail);
    if (!detailed) return;

    ctx.strokeStyle = this.ink(dark ? 0.8 : 0.75);
    ctx.lineWidth = 0.6;
    ctx.stroke(sail);

    // Seams: the panels a sail is cut from.
    ctx.strokeStyle = this.ink(dark ? 0.16 : 0.18);
    ctx.lineWidth = 0.35;
    const seams =
      which === "main"
        ? [
            [-74, -6, -8],
            [-55, -14, -11],
            [-36, -22, -13],
          ]
        : [
            [-66, 12, 6],
            [-46, 22, 9],
            [-30, 29, 11],
          ];
    for (const [y, reach, sag] of seams) {
      ctx.beginPath();
      ctx.moveTo(which === "main" ? 0.6 : 6, y);
      ctx.quadraticCurveTo(reach * 0.5, y + sag * 0.25, reach, y + 2);
      ctx.stroke();
    }
    if (which !== "main") return;

    const traces = [
      [
        [-3, -78],
        [-3, -64],
        [-11, -56],
        [-11, -40],
      ],
      [
        [-5, -34],
        [-15, -34],
        [-22, -27],
        [-30, -27],
      ],
    ];
    ctx.lineWidth = 0.42;
    for (const [index, trace] of traces.entries()) {
      ctx.strokeStyle = this.ink(dark ? 0.5 : 0.55);
      ctx.beginPath();
      ctx.moveTo(trace[0][0], trace[0][1]);
      for (const [x, y] of trace.slice(1)) ctx.lineTo(x, y);
      ctx.stroke();
      const [nx, ny] = trace[trace.length - 1];
      ctx.fillStyle = this.ink(dark ? 0.85 : 0.75);
      ctx.beginPath();
      ctx.arc(nx, ny, 0.95, 0, Math.PI * 2);
      ctx.fill();

      const period = 2.8 + index * 1.5;
      const k = this.fract((t + this.seed * (index + 1)) / period) * 2.2;
      if (k <= 1) {
        const [px, py] = this.along(trace, k);
        this.glow(px, py, 3.2, dark ? 0.95 : 0.7);
      }
    }
  }
}
