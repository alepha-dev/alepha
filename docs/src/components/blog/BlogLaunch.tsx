import { useEffect, useRef, useState } from "react";

// -----------------------------------------------------------------------------
// Scene

/**
 * The scene's frame: every position below is in these units. The pictures
 * are 3D renders of one scene from one camera, so the rocket's picture lands
 * on the pad's to the pixel.
 */
const VW = 960;
const VH = 540;

/** The rocket's picture, standing on the launch table. */
const ROCKET = { x: 316.29, y: 68.58, width: 136.75, height: 394.48 };
const CENTER = {
  x: ROCKET.x + ROCKET.width / 2,
  y: ROCKET.y + ROCKET.height / 2,
};
/** The engine bell's exit, from the rocket's centre. */
const ENGINE = { x: 387.2 - CENTER.x, y: 453.92 - CENTER.y };
/** The ground under the launch table, where the flame lands. */
const GROUND = { x: 387.2, y: 498 };
const BEACON = { x: 563.4, y: 18.3 };

/** How far the sky goes above the frame: as far as the camera ever tilts. */
const SKY_TOP = -1300;

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

interface Star {
  x: number;
  y: number;
  r: number;
  opacity: number;
  color: string;
  twinkles: boolean;
  delay: number;
}

/**
 * The stars, the same on the server and in the browser. The floodlights'
 * haze hides the low ones, none is drawn over the tower, and a band of them
 * crosses the part of the sky the camera ends on.
 */
const STARS = (() => {
  let seed = 11;
  const next = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const colors = ["#fff", "#fff", "#fff", "#cfe0ff", "#ffe9cf"];
  const stars: Star[] = [];
  const add = (x: number, y: number, dim: number, index: number) => {
    const r = Math.round((0.4 + next() ** 4 * 1.7) * 10) / 10;
    const haze = clamp((190 - y) / 190, 0, 1);
    const opacity = Math.round((0.2 + next() * 0.7) * haze * dim * 100) / 100;
    const color = colors[Math.floor(next() * colors.length)];
    const delay = Math.round(next() * 40) / 10;
    if (opacity < 0.04 || x < 0 || x > VW || y < SKY_TOP) return;
    if (y > -20 && x > 530 && x < 600) return;
    stars.push({
      x: Math.round(x),
      y: Math.round(y),
      r,
      opacity,
      color,
      twinkles: index % 7 === 0,
      delay,
    });
  };
  for (let index = 0; index < 520; index++) {
    add(next() * VW, SKY_TOP + next() * (190 - SKY_TOP), 1, index);
  }
  // The band: a line across the last frame, and stars scattered around it.
  for (let index = 0; index < 420; index++) {
    const along = next() * 1.2 - 0.1;
    const spread = (next() + next() + next() - 1.5) * 150;
    add(
      along * VW + spread * 0.3,
      -610 - along * 330 + spread,
      0.75,
      index + 3,
    );
  }
  return stars;
})();

const TWINKLE_PATH =
  "M0 -18C2 -4 4 -2 18 0C4 2 2 4 0 18C-2 4 -4 2 -18 0C-4 -2 -2 -4 0 -18Z";

// -----------------------------------------------------------------------------
// Launch

/** Seconds the engine burns before the rocket leaves the table. */
const HOLD = 1.6;
/** Seconds from lift-off to the last sight of the rocket. */
const FLIGHT = 11;
/** Seconds the star shines once the rocket is gone. */
const TWINKLE = 1.2;
/** Seconds the camera takes to come to rest on the sky, after the star. */
const SETTLE = 2.4;

/** The rocket's acceleration off the table, in units per second squared. */
const ACCEL = 36;
/** How far the rocket rises in the frame before the camera follows it. */
const LEAD = 40;
/** The most the camera tilts up, in units of sky. */
const TILT = 1050;
/** When the rocket starts to look smaller, in seconds after lift-off. */
const RECEDE = 4.5;
/** How far gone the rocket is when it starts to say "Weee", from 0 to 1. */
const WEE_FROM = 0.3;
/** Where the rocket ends in the frame, from where the camera holds it. */
const DRIFT = { x: 120, y: -70 };

/** How far the smoke canvas reaches past the scene, in CSS pixels: the same as in the stylesheet. */
const SMOKE_MARGIN = { x: 220, top: 80, bottom: 200 };

interface Puff {
  /** In the pad's own space: the camera's tilt is added when it is drawn. */
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  grow: number;
  age: number;
  life: number;
  tone: number;
  alpha: number;
  /** Ground smoke rolls out of the scene; the rocket's trail stays in its sky. */
  spill: boolean;
}

const SMOKE_TONES: Array<[number, number, number]> = [
  [208, 212, 219],
  [174, 180, 190],
  [138, 145, 158],
];

type Stop = [offset: number, r: number, g: number, b: number, alpha: number];

/** A soft ball, drawn once and stamped: smoke, or a piece of flame. */
const sprite = (stops: Stop[]): HTMLCanvasElement => {
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const fill = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    for (const [offset, r, g, b, alpha] of stops) {
      fill.addColorStop(offset, `rgba(${r},${g},${b},${alpha})`);
    }
    ctx.fillStyle = fill;
    ctx.fillRect(0, 0, 128, 128);
  }
  return canvas;
};

const smokeSprite = ([r, g, b]: [number, number, number]) =>
  sprite([
    [0, r, g, b, 0.9],
    [0.55, r, g, b, 0.5],
    [1, r, g, b, 0],
  ]);

/** The flame, from its white core to its red tail. */
const flameSprites = () => ({
  core: sprite([
    [0, 255, 252, 240, 1],
    [0.4, 255, 228, 170, 0.75],
    [1, 255, 190, 90, 0],
  ]),
  body: sprite([
    [0, 255, 196, 96, 0.95],
    [0.5, 255, 132, 36, 0.5],
    [1, 255, 90, 10, 0],
  ]),
  tail: sprite([
    [0, 255, 120, 40, 0.8],
    [0.5, 214, 62, 16, 0.38],
    [1, 160, 30, 8, 0],
  ]),
});

interface LaunchParts {
  root: HTMLElement;
  scene: HTMLElement;
  world: HTMLElement;
  rocket: HTMLElement;
  rocketLit: HTMLElement;
  padLit: HTMLElement;
  twinkle: SVGSVGElement;
  wee: HTMLElement;
  flame: HTMLCanvasElement;
  smoke: HTMLCanvasElement;
}

/** Fits a canvas to an element, in device pixels, and says how many per CSS pixel. */
const fit = (
  canvas: HTMLCanvasElement,
  cssWidth: number,
  cssHeight: number,
): number => {
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  const width = Math.round(cssWidth * ratio);
  const height = Math.round(cssHeight * ratio);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  return ratio;
};

/** The camera's tilt as the scene's own transform: it holds when the scene is resized. */
const tilted = (x: number, y: number): string =>
  `translate3d(${(x / VW) * 100}%, ${(y / VH) * 100}%, 0)`;

/**
 * Without motion: no shake, no smoke, no camera move. The pad fades out, the
 * sky fades in where the camera would have ended, and the star shines there.
 */
const runQuiet = (parts: LaunchParts, onDone: () => void): (() => void) => {
  let frame = 0;
  let swapped = false;
  const start = performance.now();
  const tick = (now: number) => {
    const clock = (now - start) / 1000;
    if (clock >= 0.8 && !swapped) {
      swapped = true;
      parts.rocket.style.opacity = "0";
      parts.world.style.transform = tilted(0, TILT - 50);
    }
    parts.world.style.opacity = String(Math.abs(clamp(clock / 0.8, 0, 2) - 1));
    const shine = clamp((clock - 1.6) / TWINKLE, 0, 1);
    parts.twinkle.style.transform = `rotate(${90 * shine}deg) scale(${1.5 * Math.sin(Math.PI * shine)})`;
    if (shine >= 1) {
      parts.world.style.opacity = "";
      onDone();
      return;
    }
    frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);
  return () => cancelAnimationFrame(frame);
};

/**
 * Runs the launch, frame by frame, straight on the elements. The engine
 * lights and the rocket leaves its table slowly; the camera tilts up to keep
 * it in the frame, so the pad sinks and the stars come down, until the rocket
 * is a point of light and a star shines where it went. The camera stays
 * there, on the sky. The page shakes while the engine is close, and the smoke
 * rolls out of the scene. Returns what stops it.
 */
const runLaunch = (parts: LaunchParts, onDone: () => void): (() => void) => {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    return runQuiet(parts, onDone);
  }
  const page = parts.root.closest("article") as HTMLElement | null;
  const smokeCtx = parts.smoke.getContext("2d");
  const flameCtx = parts.flame.getContext("2d");
  const smokeSprites = SMOKE_TONES.map(smokeSprite);
  const fire = flameSprites();
  const puffs: Puff[] = [];
  const rand = (min: number, max: number) => min + Math.random() * (max - min);

  let frame = 0;
  let last = performance.now();
  let clock = 0;
  /** How far the camera has tilted up. */
  let tilt = 0;
  /** How fast it tilts, to bring it to rest once the rocket is gone. */
  let tiltSpeed = 0;
  let groundDebt = 0;
  let trailDebt = 0;

  const spawnGround = () => {
    const side = Math.random() < 0.5 ? -1 : 1;
    puffs.push({
      x: GROUND.x + rand(-12, 12),
      y: GROUND.y - rand(4, 20),
      vx: side * rand(170, 760),
      vy: rand(-60, 60),
      r: rand(12, 22),
      grow: rand(28, 52),
      age: 0,
      life: rand(3.5, 6.5),
      tone: Math.floor(rand(0, 3)),
      alpha: 0.6,
      spill: true,
    });
  };

  const spawnTrail = (x: number, y: number, scale: number) => {
    puffs.push({
      x: x + rand(-5, 5) * scale,
      y,
      vx: rand(-16, 16) * scale,
      vy: rand(10, 60) * scale,
      r: rand(9, 15) * scale,
      grow: rand(12, 26) * scale,
      age: 0,
      life: rand(1.8, 3.4),
      tone: Math.floor(rand(0, 3)),
      alpha: 0.5,
      spill: false,
    });
  };

  const drawSmoke = (dt: number, unitCss: number, shake: number[]) => {
    if (!smokeCtx) return;
    const ratio = fit(
      parts.smoke,
      parts.root.clientWidth + SMOKE_MARGIN.x * 2,
      parts.root.clientHeight + SMOKE_MARGIN.top + SMOKE_MARGIN.bottom,
    );
    const unit = unitCss * ratio;
    const left = SMOKE_MARGIN.x * ratio;
    const top = SMOKE_MARGIN.top * ratio;
    smokeCtx.clearRect(0, 0, parts.smoke.width, parts.smoke.height);
    for (let i = puffs.length - 1; i >= 0; i--) {
      const puff = puffs[i];
      puff.age += dt;
      if (puff.age >= puff.life) {
        puffs.splice(i, 1);
        continue;
      }
      const drag = Math.exp(-1.2 * dt);
      puff.vx *= drag;
      puff.vy = puff.vy * drag - 9 * dt;
      puff.x += puff.vx * dt;
      puff.y += puff.vy * dt;
      puff.r += puff.grow * dt;
    }
    for (const puff of puffs) {
      if (!puff.spill) continue;
      const fadeIn = Math.min(1, puff.age / 0.15);
      const fadeOut = 1 - puff.age / puff.life;
      smokeCtx.globalAlpha = puff.alpha * fadeIn * fadeOut;
      const size = puff.r * 2 * unit;
      smokeCtx.drawImage(
        smokeSprites[puff.tone],
        left + (puff.x + shake[0]) * unit - size / 2,
        top + (puff.y + tilt + shake[1]) * unit - size / 2,
        size,
        size,
      );
    }
    smokeCtx.globalAlpha = 1;
  };

  /**
   * The flame: soft balls stamped along the rocket's axis and added up, white
   * at the bell, red at the tail. It stops at the ground while the rocket is
   * over it and spreads there.
   */
  const drawFlame = (
    unitCss: number,
    engine: { x: number; y: number },
    axis: { x: number; y: number },
    scale: number,
    thrust: number,
    ground: number,
    seen: number,
    shake: number[],
  ) => {
    if (!flameCtx) return;
    const ratio = fit(
      parts.flame,
      parts.scene.clientWidth,
      parts.scene.clientHeight,
    );
    const unit = unitCss * ratio;
    flameCtx.clearRect(0, 0, parts.flame.width, parts.flame.height);
    for (const puff of puffs) {
      if (puff.spill) continue;
      const fadeIn = Math.min(1, puff.age / 0.15);
      const fadeOut = 1 - puff.age / puff.life;
      flameCtx.globalAlpha = puff.alpha * fadeIn * fadeOut;
      const size = puff.r * 2 * unit;
      flameCtx.drawImage(
        smokeSprites[puff.tone],
        (puff.x + shake[0]) * unit - size / 2,
        (puff.y + tilt + shake[1]) * unit - size / 2,
        size,
        size,
      );
    }
    flameCtx.globalAlpha = 1;
    if (thrust <= 0 || seen <= 0) return;
    flameCtx.globalCompositeOperation = "lighter";
    const stamp = (
      image: HTMLCanvasElement,
      x: number,
      y: number,
      radius: number,
      alpha: number,
      squash = 1,
    ) => {
      flameCtx.globalAlpha = clamp(alpha, 0, 1);
      flameCtx.drawImage(
        image,
        (x - radius) * unit,
        (y - radius * squash) * unit,
        radius * 2 * unit,
        radius * 2 * squash * unit,
      );
    };

    /** The room under the bell before the ground. */
    const room = axis.y > 0.2 ? (ground - engine.y) / axis.y : Infinity;
    const full = 430 * scale * thrust * rand(0.9, 1.08);
    const length = Math.min(full, Math.max(8, room));
    const blocked = clamp(1 - room / Math.max(1, full), 0, 1);

    stamp(
      fire.body,
      engine.x + axis.x * length * 0.2,
      engine.y + axis.y * length * 0.2,
      Math.max(3 / unitCss, 190 * scale * thrust),
      0.3 * seen,
    );
    const steps = 36;
    for (let i = 0; i < steps; i++) {
      const u = (i + Math.random()) / steps;
      const swell = Math.sin(Math.PI * Math.min(1, u * 1.1)) ** 0.8;
      const radius = scale * thrust * (13 + 34 * swell) * rand(0.85, 1.15);
      const wobble = rand(-3, 3) * scale * (0.3 + u);
      stamp(
        u < 0.22 ? fire.core : u < 0.6 ? fire.body : fire.tail,
        engine.x + axis.x * length * u - axis.y * wobble,
        engine.y + axis.y * length * u + axis.x * wobble,
        radius,
        (0.1 + 0.34 * (1 - u) ** 0.8) * seen,
      );
    }
    for (let i = 0; i < 9; i++) {
      const u = (i + Math.random()) / 9;
      stamp(
        fire.core,
        engine.x + axis.x * length * 0.42 * u,
        engine.y + axis.y * length * 0.42 * u,
        scale * thrust * (9 - 4 * u),
        0.75 * seen,
      );
    }
    if (blocked > 0) {
      const spread = blocked * thrust;
      stamp(fire.body, GROUND.x, ground - 8, 210 * spread, 0.5, 0.26);
      stamp(fire.core, GROUND.x, ground - 8, 110 * spread, 0.6, 0.24);
    }
    /** Far away, the rocket is its flame: a point of light. */
    if (scale < 0.2) {
      stamp(fire.core, engine.x, engine.y, 3.4 / unitCss, 0.9 * seen);
    }
    flameCtx.globalAlpha = 1;
    flameCtx.globalCompositeOperation = "source-over";
  };

  const stop = () => {
    cancelAnimationFrame(frame);
    parts.wee.style.opacity = "0";
    if (page) page.style.transform = "";
    // The camera stays where it is: on the sky, once the launch is over.
    parts.world.style.transform = tilted(0, tilt);
    parts.padLit.style.opacity = "0";
    smokeCtx?.clearRect(0, 0, parts.smoke.width, parts.smoke.height);
    flameCtx?.clearRect(0, 0, parts.flame.width, parts.flame.height);
  };

  const tick = (now: number) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    clock += dt;
    const unit = parts.scene.clientWidth / VW;

    /** The engine's thrust, from nothing to full. */
    const thrust = clamp(clock / 1.1, 0, 1);
    /** Seconds since the rocket left its table. */
    const flight = Math.max(0, clock - HOLD);
    const height = 0.5 * ACCEL * flight * flight;
    /** The rocket rises in the frame first, then the camera holds it there. */
    const lead = LEAD * Math.tanh(height / LEAD);
    /** How far the rocket has gone, from close (0) to out of sight (1). */
    const far = clamp((flight - RECEDE) / (FLIGHT - RECEDE), 0, 1);
    const scale = Math.exp(-4.2 * far * far);
    const turn = 16 * far ** 1.5;
    const gone = clamp((far - 0.88) / 0.12, 0, 1);

    /** The star: it opens, turns and closes once the rocket is out of sight. */
    const shine = clamp((clock - HOLD - FLIGHT) / TWINKLE, 0, 1);
    const settling = clock - HOLD - FLIGHT - TWINKLE;

    // The camera: it follows the rocket up, ever slower as the rocket gets
    // far, and comes to rest on the sky once the star is out.
    if (settling > 0) {
      tiltSpeed *= Math.exp(-2.4 * dt);
      tilt += tiltSpeed * dt;
    } else {
      const follow = TILT * (1 - Math.exp(-(height - lead) / TILT));
      const next = tilt + (follow - tilt) * (1 - Math.exp(-8 * dt));
      tiltSpeed = (next - tilt) / dt;
      tilt = next;
    }

    const rumble = thrust * (1 - clamp(flight / 8, 0, 1)) ** 2 * (1 - shine);
    const shake =
      rumble > 0.01 ? [rand(-5, 5) * rumble, rand(-5, 5) * rumble] : [0, 0];
    parts.world.style.transform = tilted(shake[0], tilt + shake[1]);
    if (page) {
      const push = 4.5 * rumble;
      page.style.transform =
        rumble > 0.01
          ? `translate3d(${rand(-push, push)}px, ${rand(-push, push)}px, 0)`
          : "";
    }

    // The rocket, where the camera sees it.
    const jitter = flight === 0 ? rumble * 1.2 : 0;
    const x = CENTER.x + DRIFT.x * far * far + rand(-jitter, jitter) + shake[0];
    const y =
      CENTER.y - lead + DRIFT.y * far * far + rand(-jitter, jitter) + shake[1];
    parts.rocket.style.transform = `translate3d(${(x - CENTER.x - shake[0]) * unit}px, ${(y - CENTER.y - tilt - shake[1]) * unit}px, 0) rotate(${turn}deg) scale(${scale})`;
    parts.rocket.style.opacity = String(1 - gone);
    parts.rocketLit.style.opacity = String(
      thrust * clamp(0.55 + height / 400, 0, 1),
    );
    parts.padLit.style.opacity = String(
      thrust * clamp(1 - (height - 60) / 440, 0, 1) * rand(0.86, 1),
    );

    const angle = (turn * Math.PI) / 180;
    const sin = Math.sin(angle);
    const cos = Math.cos(angle);
    const engine = {
      x: x + scale * (ENGINE.x * cos - ENGINE.y * sin),
      y: y + scale * (ENGINE.x * sin + ENGINE.y * cos),
    };
    const axis = { x: -sin, y: cos };
    drawFlame(
      unit,
      engine,
      axis,
      scale,
      thrust,
      GROUND.y + tilt + shake[1],
      1 - gone,
      shake,
    );

    parts.twinkle.style.transform = `rotate(${90 * shine}deg) scale(${1.5 * Math.sin(Math.PI * shine)})`;

    // What the rocket says on its way out, longer the further it goes.
    const glee = clamp((far - WEE_FROM) / (1 - WEE_FROM), 0, 1);
    const said = `W${"e".repeat(3 + Math.floor(glee * 17))}`;
    if (parts.wee.textContent !== said) parts.wee.textContent = said;
    parts.wee.style.opacity = String(clamp(glee / 0.12, 0, 1) * (1 - gone));
    parts.wee.style.fontSize = `${Math.max(10, (13 + 12 * scale) * unit)}px`;
    parts.wee.style.transform = `translate3d(${(x + (ROCKET.width / 2) * scale + 12) * unit}px, ${(y - 30 * scale) * unit}px, 0) translateY(-50%) rotate(-7deg)`;

    if (height < 220) {
      groundDebt += 90 * thrust * (1 - height / 220) * dt;
      for (; groundDebt >= 1; groundDebt--) spawnGround();
    }
    if (flight > 0.3 && gone < 0.5) {
      trailDebt += 34 * dt;
      for (; trailDebt >= 1; trailDebt--) {
        const reach = rand(150, 330) * scale;
        spawnTrail(
          engine.x - shake[0] + axis.x * reach,
          engine.y - shake[1] - tilt + axis.y * reach,
          Math.max(0.12, scale),
        );
      }
    }
    drawSmoke(dt, unit, shake);

    if (settling >= SETTLE && puffs.length === 0) {
      stop();
      onDone();
      return;
    }
    frame = requestAnimationFrame(tick);
  };

  frame = requestAnimationFrame(tick);
  return stop;
};

// -----------------------------------------------------------------------------
// Drawing

type Phase = "idle" | "launching" | "gone";

const percent = (value: number, of: number): string =>
  `${Math.round((value / of) * 1e5) / 1e3}%`;

/**
 * Launch day: a rocket on its pad, at night, and a big red button on the
 * ground. Pressing it lights the engine, and the camera follows the rocket up
 * until it is a star that shines and goes out. The camera stays on the sky
 * after that: a rocket launches once.
 */
export const BlogLaunch = () => {
  const [phase, setPhase] = useState<Phase>("idle");

  const root = useRef<HTMLDivElement>(null);
  const scene = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const rocket = useRef<HTMLDivElement>(null);
  const rocketLit = useRef<HTMLImageElement>(null);
  const padLit = useRef<HTMLImageElement>(null);
  const twinkle = useRef<SVGSVGElement>(null);
  const wee = useRef<HTMLSpanElement>(null);
  const flame = useRef<HTMLCanvasElement>(null);
  const smoke = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (phase !== "launching") return;
    if (
      !root.current ||
      !scene.current ||
      !world.current ||
      !rocket.current ||
      !rocketLit.current ||
      !padLit.current ||
      !twinkle.current ||
      !wee.current ||
      !flame.current ||
      !smoke.current
    ) {
      return;
    }
    return runLaunch(
      {
        root: root.current,
        scene: scene.current,
        world: world.current,
        rocket: rocket.current,
        rocketLit: rocketLit.current,
        padLit: padLit.current,
        twinkle: twinkle.current,
        wee: wee.current,
        flame: flame.current,
        smoke: smoke.current,
      },
      () => setPhase("gone"),
    );
  }, [phase]);

  const idle = phase === "idle";

  return (
    <figure className="eco-blog-figure">
      <div ref={root} className={`eco-launch is-${phase}`}>
        <div ref={scene} className="eco-launch-scene">
          <div ref={world} className="eco-launch-world">
            <div className="eco-launch-sky" />
            <img
              className="eco-launch-pad"
              src="/blog/v1/pad.webp"
              alt=""
              draggable={false}
            />
            <img
              ref={padLit}
              className="eco-launch-pad is-lit"
              src="/blog/v1/pad-lit.webp"
              alt=""
              draggable={false}
            />
            <svg
              className="eco-launch-stars"
              viewBox={`0 ${SKY_TOP} ${VW} ${VH - SKY_TOP}`}
              aria-hidden="true"
              focusable="false"
            >
              {STARS.map((star, index) => (
                <circle
                  key={index}
                  cx={star.x}
                  cy={star.y}
                  r={star.r}
                  fill={star.color}
                  opacity={star.opacity}
                  className={star.twinkles ? "eco-launch-star" : undefined}
                  style={
                    star.twinkles
                      ? { animationDelay: `${star.delay}s` }
                      : undefined
                  }
                />
              ))}
            </svg>
            <span
              className="eco-launch-beacon"
              style={{
                left: percent(BEACON.x, VW),
                top: percent(BEACON.y, VH),
              }}
            />
            <div
              ref={rocket}
              className="eco-launch-rocket"
              style={{
                left: percent(ROCKET.x, VW),
                top: percent(ROCKET.y, VH),
                width: percent(ROCKET.width, VW),
                height: percent(ROCKET.height, VH),
              }}
            >
              <img src="/blog/v1/rocket.webp" alt="" draggable={false} />
              <img
                ref={rocketLit}
                className="is-lit"
                src="/blog/v1/rocket-lit.webp"
                alt=""
                draggable={false}
              />
            </div>
            <button
              type="button"
              className="eco-launch-button"
              aria-label="Launch"
              aria-pressed={!idle}
              disabled={!idle}
              onClick={() => setPhase("launching")}
            >
              <img src="/blog/v1/button-up.webp" alt="" draggable={false} />
              <img
                className="is-down"
                src="/blog/v1/button-down.webp"
                alt=""
                draggable={false}
              />
            </button>
          </div>
          <canvas ref={flame} className="eco-launch-flame" aria-hidden="true" />
          <svg
            ref={twinkle}
            className="eco-launch-twinkle"
            viewBox="-20 -20 40 40"
            aria-hidden="true"
            focusable="false"
            style={{
              left: percent(CENTER.x + DRIFT.x - 20, VW),
              top: percent(CENTER.y - LEAD + DRIFT.y - 20, VH),
              width: percent(40, VW),
            }}
          >
            <path d={TWINKLE_PATH} fill="#fff" />
          </svg>
          <span ref={wee} className="eco-launch-wee" aria-hidden="true" />
        </div>
        <canvas ref={smoke} className="eco-launch-smoke" aria-hidden="true" />
      </div>
    </figure>
  );
};
