import { type CSSProperties, useEffect, useRef, useState } from "react";

import {
  FIRST_TENANT,
  monthlyCost,
  TANK_LIMIT,
  tenantName,
} from "./tenantTank.ts";

// -----------------------------------------------------------------------------
// Fish

/** Cloudflare's mark for Workers, in a frame of 48. */
const WORKER_MARK =
  "m18.63 37.418-9.645-12.9 9.592-12.533-1.852-2.527L5.917 23.595l-.015 1.808 10.86 14.542zM21.997 6.503h-3.712l13.387 18.3-13.072 17.7h3.735L35.4 24.81zM29.175 6.503h-3.758l13.598 18.082-13.598 17.918h3.765l12.908-17.01v-1.808z";

/** A database, its name written on it: a can, and the line of its lid. */
const CAN = "M-13 -11C-13 -18 13 -18 13 -11V11C13 18 -13 18 -13 11Z";
const LID = "M-13 -11C-13 -4.5 13 -4.5 13 -11";

/** The Worker leads; D1 and R2 follow, as the fish's tail. */
const ORGANS: Array<{ x: number; y: number; label?: string }> = [
  { x: 34, y: 0 },
  { x: -33, y: -25, label: "D1" },
  { x: -33, y: 25, label: "R2" },
];

interface Pose {
  /** Which way it looks: 1 right, -1 left, and through 0 as it turns. */
  facing: number;
  /** How much the nose points down, from -1 to 1. */
  pitch: number;
  /** Where the tail is in its beat, from -1 to 1. */
  beat: number;
}

const REST: Pose = { facing: 1, pitch: 0, beat: 0 };

const organsAt = (pose: Pose): Array<{ x: number; y: number }> =>
  ORGANS.map((organ, index) =>
    index === 0
      ? { x: organ.x * pose.facing, y: pose.pitch * 9 - pose.beat * 1.5 }
      : {
          x: organ.x * pose.facing + pose.beat * (index === 1 ? 2.5 : -2.5),
          y: organ.y - pose.pitch * 5 + pose.beat * 3,
        },
  );

const round = (value: number): number => Math.round(value * 100) / 100;

const pointsOf = (at: Array<{ x: number; y: number }>): string =>
  at.map(({ x, y }) => `${round(x)},${round(y)}`).join(" ");

const translateOf = ({ x, y }: { x: number; y: number }): string =>
  `translate(${round(x)} ${round(y)})`;

/** A place in the tank, as fractions of it: it holds when the tank is resized. */
const placeOf = (x: number, y: number): string =>
  `translate3d(${round(x * 100)}cqw, ${round(y * 100)}cqh, 0) translate(-50%, -50%)`;

// -----------------------------------------------------------------------------
// Water

/** Where the first fish waits for the page to wake up. */
const START = { x: 0.42, y: 0.45 };
/** How low a fish swims, as a fraction of the tank. */
const FLOOR = 0.95;

interface Swimmer {
  element: HTMLElement;
  body: SVGPolygonElement;
  organs: SVGGElement[];
  x: number;
  y: number;
  vx: number;
  vy: number;
  goal: { x: number; y: number };
  /** Seconds left before it changes its mind. */
  patience: number;
  speed: number;
  facing: number;
  phase: number;
}

interface Bubble {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  age: number;
  life: number;
  /** A bubble rises and sways; a burst's drop flies out and slows down. */
  rises: boolean;
}

const rand = (min: number, max: number): number =>
  min + Math.random() * (max - min);

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

/**
 * The life in the tank, drawn straight on the elements: each fish swims to a
 * place, changes its mind, keeps clear of the others, and holds still under
 * the pointer so it can be clicked. With reduced motion a fish takes a place
 * and stays there, and nothing bubbles.
 */
class Tank {
  protected readonly root: HTMLElement;
  protected readonly canvas: HTMLCanvasElement;
  protected readonly swimmers = new Map<number, Swimmer>();
  protected readonly bubbles: Bubble[] = [];
  protected readonly quiet = window.matchMedia(
    "(prefers-reduced-motion: reduce)",
  ).matches;
  protected readonly resizing: ResizeObserver;
  protected readonly watching: IntersectionObserver;
  protected width = 1;
  protected height = 1;
  protected ratio = 1;
  protected frame = 0;
  protected last = 0;
  protected clock = 0;
  protected idle = 0;

  constructor(root: HTMLElement, canvas: HTMLCanvasElement) {
    this.root = root;
    this.canvas = canvas;
    this.measure();
    this.resizing = new ResizeObserver(() => this.measure());
    this.resizing.observe(root);
    // A tank scrolled out of sight costs nothing.
    this.watching = new IntersectionObserver(([entry]) => {
      cancelAnimationFrame(this.frame);
      if (!entry?.isIntersecting || this.quiet) return;
      this.last = performance.now();
      this.frame = requestAnimationFrame(this.tick);
    });
    this.watching.observe(root);
  }

  public stop(): void {
    cancelAnimationFrame(this.frame);
    this.resizing.disconnect();
    this.watching.disconnect();
  }

  /** Lets a fish in: out of the pipe, or where the page drew it. */
  public add(id: number, element: HTMLElement, pipe?: HTMLElement): void {
    if (this.swimmers.has(id)) return;
    const at = pipe ? this.mouthOf(pipe) : START;
    const body = element.querySelector("polygon");
    if (!body) return;
    const fish: Swimmer = {
      element,
      body,
      organs: [...element.querySelectorAll<SVGGElement>("[data-organ]")],
      x: at.x,
      y: at.y,
      vx: 0,
      vy: 0,
      goal: at,
      patience: 0,
      speed: rand(26, 54),
      facing: 1,
      phase: rand(0, Math.PI * 2),
    };
    this.swimmers.set(id, fish);
    if (this.quiet) {
      if (pipe) Object.assign(fish, this.clearing(fish));
      element.style.transform = placeOf(fish.x, fish.y);
      return;
    }
    if (pipe) {
      fish.vy = 150;
      fish.vx = -60;
      fish.facing = -1;
      fish.goal = this.clearing(fish);
      fish.patience = rand(6, 10);
      element.style.transform = placeOf(fish.x, fish.y);
      this.burst(at.x, at.y, 14);
      pipe.animate([{}, { transform: "scale(1.16, 0.93)", offset: 0.35 }, {}], {
        duration: 380,
        easing: "cubic-bezier(0.3, 1.5, 0.5, 1)",
      });
    }
  }

  public remove(id: number): void {
    const fish = this.swimmers.get(id);
    if (!fish) return;
    this.swimmers.delete(id);
    if (!this.quiet) this.burst(fish.x, fish.y, 26);
  }

  /** Just under the pipe's mouth, wherever the frame puts it. */
  protected mouthOf(pipe: HTMLElement): { x: number; y: number } {
    const water = this.root.getBoundingClientRect();
    const box = pipe.getBoundingClientRect();
    return {
      x: (box.left + box.width / 2 - water.left) / this.width,
      y: (box.bottom + 14 - water.top) / this.height,
    };
  }

  protected measure(): void {
    this.width = this.root.clientWidth || 1;
    this.height = this.root.clientHeight || 1;
    this.ratio = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(this.width * this.ratio);
    this.canvas.height = Math.round(this.height * this.ratio);
  }

  /** How close to the walls a fish may go, its name included. */
  protected reach(fish: Swimmer) {
    const dx = Math.min(0.5, (fish.element.offsetWidth / 2 + 4) / this.width);
    const dy = (fish.element.offsetHeight / 2 + 4) / this.height;
    return {
      left: dx,
      right: 1 - dx,
      top: dy + 0.05,
      bottom: FLOOR - dy,
    };
  }

  /**
   * How far a fish is from another, 1 being just clear of it: a name is wider
   * than its fish is tall, so they need more room side by side. With the way
   * out, as a direction.
   */
  protected between(
    fish: Swimmer,
    other: Swimmer,
  ): { far: number; x: number; y: number } {
    const width = (fish.element.offsetWidth + other.element.offsetWidth) / 2;
    const x = ((fish.x - other.x) * this.width) / width;
    const y =
      ((fish.y - other.y) * this.height) / (fish.element.offsetHeight * 1.05);
    const far = Math.hypot(x, y);
    return far > 0
      ? { far, x: x / far, y: y / far }
      : { far, x: rand(-1, 1), y: rand(-1, 1) };
  }

  /** Of a few places, the one farthest from every other fish. */
  protected clearing(fish: Swimmer): { x: number; y: number } {
    const others = [...this.swimmers.values()].filter((it) => it !== fish);
    let best = this.somewhere(fish);
    let room = -1;
    for (let i = 0; i < 30; i++) {
      const at = this.somewhere(fish);
      const near = Math.min(
        ...others.map((it) => this.between({ ...fish, ...at }, it).far),
      );
      if (near > room) {
        room = near;
        best = at;
      }
    }
    return best;
  }

  protected somewhere(fish: Swimmer): { x: number; y: number } {
    const reach = this.reach(fish);
    return {
      x: rand(reach.left, reach.right),
      y: rand(reach.top, reach.bottom),
    };
  }

  protected burst(x: number, y: number, count: number): void {
    for (let i = 0; i < count; i++) {
      const angle = rand(0, Math.PI * 2);
      const force = rand(40, 210);
      const rises = i % 3 === 0;
      this.bubbles.push({
        x: x * this.width + rand(-8, 8),
        y: y * this.height + rand(-8, 8),
        vx: Math.cos(angle) * force,
        vy: Math.sin(angle) * force,
        r: rand(1.5, rises ? 7 : 4),
        age: 0,
        life: rises ? rand(1.4, 3) : rand(0.35, 0.8),
        rises,
      });
    }
  }

  protected readonly tick = (now: number): void => {
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    this.clock += dt;
    const all = [...this.swimmers.values()];
    for (const fish of all) this.swim(fish, all, dt);
    this.fizz(dt);
    this.frame = requestAnimationFrame(this.tick);
  };

  protected swim(fish: Swimmer, all: Swimmer[], dt: number): void {
    const held = fish.element.matches(":hover, :focus-visible");
    const reach = this.reach(fish);
    fish.patience -= dt;
    let dx = (fish.goal.x - fish.x) * this.width;
    let dy = (fish.goal.y - fish.y) * this.height;
    if (fish.patience <= 0 || Math.hypot(dx, dy) < 24) {
      fish.goal = this.somewhere(fish);
      fish.patience = rand(4, 10);
      dx = (fish.goal.x - fish.x) * this.width;
      dy = (fish.goal.y - fish.y) * this.height;
    }
    const far = Math.hypot(dx, dy) || 1;
    const speed = held ? 0 : fish.speed;
    const ease = Math.min(1, dt * (held ? 9 : 1.3));
    fish.vx += ((dx / far) * speed - fish.vx) * ease;
    fish.vy += ((dy / far) * speed * 0.7 - fish.vy) * ease;

    if (!held) {
      for (const other of all) {
        if (other === fish) continue;
        const gap = this.between(fish, other);
        if (gap.far >= 1) continue;
        const push = (1 - gap.far) * 190 * dt;
        fish.vx += gap.x * push;
        fish.vy += gap.y * push;
      }
    }

    fish.x = clamp(
      fish.x + (fish.vx * dt) / this.width,
      reach.left,
      reach.right,
    );
    fish.y = clamp(
      fish.y + (fish.vy * dt) / this.height,
      reach.top,
      reach.bottom,
    );

    if (Math.abs(fish.vx) > 7) {
      fish.facing += (Math.sign(fish.vx) - fish.facing) * Math.min(1, dt * 4.5);
    }
    fish.phase += dt * (3 + Math.hypot(fish.vx, fish.vy) * 0.09);
    const at = organsAt({
      facing: fish.facing,
      pitch: clamp(fish.vy / 45, -1, 1),
      beat: Math.sin(fish.phase),
    });
    fish.element.style.transform = placeOf(fish.x, fish.y);
    fish.body.setAttribute("points", pointsOf(at));
    fish.organs.forEach((organ, index) => {
      organ.setAttribute("transform", translateOf(at[index]));
    });
  }

  /** The bubbles: a few rising from the sand, and every burst's. */
  protected fizz(dt: number): void {
    const ctx = this.canvas.getContext("2d");
    if (!ctx) return;
    this.idle -= dt;
    if (this.idle <= 0) {
      this.idle = rand(0.3, 1.1);
      this.bubbles.push({
        x: this.width * rand(0.05, 0.95),
        y: this.height * rand(0.78, 0.95),
        vx: 0,
        vy: -30,
        r: rand(1.5, 5),
        age: 0,
        life: 14,
        rises: true,
      });
    }
    ctx.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);
    for (let i = this.bubbles.length - 1; i >= 0; i--) {
      const bubble = this.bubbles[i];
      bubble.age += dt;
      if (bubble.age > bubble.life || bubble.y < 8) {
        this.bubbles.splice(i, 1);
        continue;
      }
      const drag = Math.exp(-dt * 4);
      bubble.vx *= drag;
      bubble.vy = bubble.rises
        ? bubble.vy * drag - (1 - drag) * (36 + bubble.r * 6)
        : bubble.vy * drag;
      const sway = bubble.rises ? Math.sin(bubble.age * 3 + i) * 7 : 0;
      bubble.x += (bubble.vx + sway) * dt;
      bubble.y += bubble.vy * dt;
      const fade = Math.min(1, (bubble.life - bubble.age) * 3);
      ctx.globalAlpha = fade * 0.75;
      ctx.strokeStyle = "#d9f4ff";
      ctx.fillStyle = "rgba(217, 244, 255, 0.22)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(bubble.x, bubble.y, bubble.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
}

// -----------------------------------------------------------------------------
// Drawing

interface Tenant {
  id: number;
  name: string;
}

/** How big a fish is drawn: they make room as the tank fills. */
const sizeFor = (count: number): number =>
  round(clamp(Math.sqrt(7 / Math.max(1, count)), 0.5, 1));

const dollars = (value: number): string => `$${value.toFixed(2)}`;

const Fish = () => {
  const at = organsAt(REST);
  return (
    <svg
      viewBox="-56 -44 112 88"
      className="eco-tank-fish-body"
      aria-hidden="true"
      focusable="false"
    >
      <polygon points={pointsOf(at)} className="eco-tank-links" />
      {ORGANS.map((organ, index) => (
        <g key={index} data-organ="" transform={translateOf(at[index])}>
          {organ.label ? (
            <>
              <path d={CAN} className="eco-tank-can" />
              <path d={LID} className="eco-tank-lid" />
              <text y={8} className="eco-tank-label">
                {organ.label}
              </text>
            </>
          ) : (
            <>
              <circle r={18} className="eco-tank-worker" />
              <path
                d={WORKER_MARK}
                transform="translate(-12.5 -12.5) scale(0.52)"
                className="eco-tank-mark"
              />
            </>
          )}
        </g>
      ))}
    </svg>
  );
};

/**
 * The pictures in front of the water, each with its box in the frame: 3D
 * renders of one scene from one camera (`scripts/blog-tank-render.py`).
 */
const PROPS = {
  weedsLeft: { left: 0, top: 0.5124, width: 0.197, height: 0.4876 },
  weedsRight: { left: 0.913, top: 0.6816, width: 0.087, height: 0.3184 },
  pipe: { left: 0.8045, top: 0, width: 0.1086, height: 0.1775 },
};

const boxOf = (box: {
  left: number;
  top: number;
  width: number;
  height: number;
}): CSSProperties => ({
  left: `${box.left * 100}%`,
  top: `${box.top * 100}%`,
  width: `${box.width * 100}%`,
  height: `${box.height * 100}%`,
});

/**
 * A multi-tenant platform as an aquarium. The button makes a tenant, and a
 * pipe lets it out in the water: a fish made of a Worker, a D1 database and an
 * R2 bucket, linked to each other and to nobody else. Clicking a fish deletes
 * it. The bill above the tank follows Cloudflare's prices.
 */
export const BlogTenantTank = () => {
  const [tenants, setTenants] = useState<Tenant[]>([
    { id: 0, name: FIRST_TENANT },
  ]);
  const nextId = useRef(1);
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const deploy = useRef<HTMLButtonElement>(null);
  const pipe = useRef<HTMLImageElement>(null);
  const elements = useRef(new Map<number, HTMLElement>());
  const tank = useRef<Tank | null>(null);

  useEffect(() => {
    if (!root.current || !canvas.current) return;
    const live = new Tank(root.current, canvas.current);
    tank.current = live;
    return () => {
      live.stop();
      tank.current = null;
    };
  }, []);

  useEffect(() => {
    for (const tenant of tenants) {
      const element = elements.current.get(tenant.id);
      if (!element) continue;
      const source = tenant.id > 0 ? pipe.current : null;
      tank.current?.add(tenant.id, element, source ?? undefined);
    }
  }, [tenants]);

  const full = tenants.length >= TANK_LIMIT;

  const create = () => {
    if (full) return;
    const id = nextId.current++;
    setTenants((prev) => [
      ...prev,
      { id, name: tenantName(prev.map((tenant) => tenant.name)) },
    ]);
  };

  const destroy = (id: number) => {
    // A deleted fish takes the focus with it: the keyboard goes back to the button.
    if (elements.current.get(id)?.matches(":focus-visible")) {
      deploy.current?.focus({ preventScroll: true });
    }
    tank.current?.remove(id);
    setTenants((prev) => prev.filter((tenant) => tenant.id !== id));
  };

  const cost = dollars(monthlyCost(tenants.length));

  return (
    <figure className="eco-blog-figure">
      <div className="eco-tank">
        <div className="eco-tank-head">
          <output className="eco-tank-bill">
            <span key={cost} className="eco-tank-cost">
              {cost}
            </span>
            <span className="eco-tank-unit"> / month</span>
            <span className="eco-tank-count">
              {tenants.length} {tenants.length === 1 ? "tenant" : "tenants"}
            </span>
          </output>
          <button
            ref={deploy}
            type="button"
            className="eco-tank-deploy"
            aria-disabled={full}
            onClick={create}
          >
            {full ? "Tank is full" : "New tenant"}
          </button>
        </div>
        <div
          ref={root}
          className="eco-tank-water"
          role="group"
          aria-label="An aquarium of tenants"
          style={{ "--fish": sizeFor(tenants.length) } as CSSProperties}
        >
          <div className="eco-tank-decor" aria-hidden="true">
            <img src="/blog/multi-tenant/back.webp" alt="" draggable={false} />
            <img
              className="eco-tank-weeds"
              src="/blog/multi-tenant/weeds-left.webp"
              alt=""
              draggable={false}
              style={boxOf(PROPS.weedsLeft)}
            />
            <img
              className="eco-tank-weeds is-late"
              src="/blog/multi-tenant/weeds-right.webp"
              alt=""
              draggable={false}
              style={boxOf(PROPS.weedsRight)}
            />
            <img
              ref={pipe}
              className="eco-tank-pipe"
              src="/blog/multi-tenant/pipe.webp"
              alt=""
              draggable={false}
              style={boxOf(PROPS.pipe)}
            />
          </div>
          {tenants.map((tenant) => (
            <button
              key={tenant.id}
              ref={(element) => {
                if (element) elements.current.set(tenant.id, element);
                else elements.current.delete(tenant.id);
              }}
              type="button"
              className="eco-tank-fish"
              aria-label={`Delete ${tenant.name}`}
              style={{ transform: placeOf(START.x, START.y) }}
              onClick={() => destroy(tenant.id)}
            >
              <span className={tenant.id > 0 ? "eco-tank-pop" : undefined}>
                <span className="eco-tank-name">{tenant.name}</span>
                <Fish />
              </span>
            </button>
          ))}
          <canvas
            ref={canvas}
            className="eco-tank-bubbles"
            aria-hidden="true"
          />
        </div>
      </div>
    </figure>
  );
};
