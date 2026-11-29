export interface FrameworkEmblemProps {
  className?: string;
  size?: number;
}

type Point = [number, number];
type Face = "top" | "left" | "right";
type Project = (x: number, y: number, z: number) => Point;

const COS30 = 0.8660254;

/** Isometric projection: x runs down-right, y down-left, z straight up. */
const iso =
  (cx: number, cy: number, r: number): Project =>
  (x, y, z) => [cx + (x - y) * r * COS30, cy + (x + y) * r * 0.5 - z * r];

const pts = (points: Point[]) =>
  points.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join(" ");

/** A point inside a face, in the face's own (u, v) coordinates. */
const onFace = (quad: Point[], u: number, v: number): Point => {
  const [a, b, , d] = quad;
  return [
    a[0] + (b[0] - a[0]) * u + (d[0] - a[0]) * v,
    a[1] + (b[1] - a[1]) * u + (d[1] - a[1]) * v,
  ];
};

const faces = (p: Project, i: number, j: number, k: number) => ({
  top: [
    p(i, j, k + 1),
    p(i + 1, j, k + 1),
    p(i + 1, j + 1, k + 1),
    p(i, j + 1, k + 1),
  ],
  left: [
    p(i, j + 1, k + 1),
    p(i + 1, j + 1, k + 1),
    p(i + 1, j + 1, k),
    p(i, j + 1, k),
  ],
  right: [
    p(i + 1, j + 1, k + 1),
    p(i + 1, j, k + 1),
    p(i + 1, j, k),
    p(i + 1, j + 1, k),
  ],
});

/** Circuit traces etched on a face, as (u, v) polylines. */
const TRACES: Record<Face, Array<[number, number]>> = {
  top: [
    [0.2, 0.28],
    [0.5, 0.28],
    [0.72, 0.5],
    [0.72, 0.8],
  ],
  left: [
    [0.16, 0.24],
    [0.46, 0.24],
    [0.62, 0.5],
    [0.62, 0.84],
  ],
  right: [
    [0.84, 0.22],
    [0.54, 0.22],
    [0.38, 0.48],
    [0.38, 0.82],
  ],
};

interface CubeProps {
  p: Project;
  at: [number, number, number];
  traces?: Face[];
  glass?: boolean;
  weight?: number;
}

/**
 * One crystal block: three lit faces (light falls from the upper left), a
 * specular bevel on the edges facing the viewer, and optional etched traces.
 */
const Cube = (props: CubeProps) => {
  const { p, at, traces = [], glass = false, weight = 1.1 } = props;
  const [i, j, k] = at;
  const f = faces(p, i, j, k);
  const opacity = glass ? 0.8 : 1;
  const hidden = p(i, j, k);

  return (
    <g strokeLinejoin="round" strokeLinecap="round">
      {glass ? (
        <g
          stroke="var(--emblem-stroke)"
          strokeOpacity="0.28"
          strokeWidth="0.7"
          fill="none"
        >
          <polyline points={pts([p(i + 1, j, k), hidden, p(i, j + 1, k)])} />
          <polyline points={pts([hidden, p(i, j, k + 1)])} />
        </g>
      ) : null}

      <polygon
        points={pts(f.left)}
        fill="url(#fw-left)"
        fillOpacity={opacity}
        stroke="var(--emblem-stroke)"
        strokeWidth={weight}
      />
      <polygon
        points={pts(f.right)}
        fill="url(#fw-right)"
        fillOpacity={opacity}
        stroke="var(--emblem-stroke)"
        strokeWidth={weight}
      />
      <polygon
        points={pts(f.top)}
        fill="url(#fw-top)"
        fillOpacity={opacity}
        stroke="var(--emblem-stroke)"
        strokeWidth={weight}
      />

      {/* Specular bevel: the two top edges and the vertical edge facing us */}
      <polyline
        points={pts([
          onFace(f.top, 0.06, 0.94),
          onFace(f.top, 0.94, 0.94),
          onFace(f.top, 0.94, 0.06),
        ])}
        fill="none"
        stroke="var(--emblem-glint)"
        strokeOpacity="0.85"
        strokeWidth="0.9"
      />
      <polyline
        points={pts([onFace(f.left, 0.93, 0.07), onFace(f.left, 0.93, 0.62)])}
        fill="none"
        stroke="var(--emblem-glint)"
        strokeOpacity="0.5"
        strokeWidth="0.8"
      />

      {traces.map((face) => {
        const line = TRACES[face].map(([u, v]) => onFace(f[face], u, v));
        const first = line[0];
        const last = line[line.length - 1];
        return (
          <g key={face} opacity={face === "right" ? 0.9 : 0.7}>
            <polyline
              points={pts(line)}
              fill="none"
              stroke={
                face === "right"
                  ? "var(--emblem-glint)"
                  : "var(--emblem-stroke)"
              }
              strokeOpacity={face === "right" ? 0.75 : 0.8}
              strokeWidth="0.75"
            />
            <circle
              cx={first[0]}
              cy={first[1]}
              r="1.5"
              fill={
                face === "right"
                  ? "var(--emblem-glint)"
                  : "var(--emblem-stroke)"
              }
            />
            <circle
              cx={last[0]}
              cy={last[1]}
              r="1.15"
              fill={
                face === "right"
                  ? "var(--emblem-glint)"
                  : "var(--emblem-stroke)"
              }
            />
          </g>
        );
      })}
    </g>
  );
};

const LIFT = 0.96;

/** The seven blocks that stay put, in painter's order (back to front). */
const STACK: Array<{ at: [number, number, number]; traces?: Face[] }> = [
  { at: [0, 0, 0] },
  { at: [1, 0, 0], traces: ["right"] },
  { at: [0, 1, 0], traces: ["left"] },
  { at: [0, 0, 1], traces: ["top"] },
  { at: [1, 1, 0], traces: ["left", "right"] },
  { at: [1, 0, 1], traces: ["right"] },
  { at: [0, 1, 1], traces: ["left", "top"] },
];

/**
 * Emblem of the Alepha framework: a block of eight crystal primitives, lit
 * from the upper left, whose last block hovers over its glowing socket.
 * Monochrome like Lore's fairy, with the product accent kept for the light
 * inside.
 */
const FrameworkEmblem = (props: FrameworkEmblemProps) => {
  const size = props.size ?? 140;
  const p = iso(100, 104, 26);
  const sat = iso(166, 62, 9);

  const socket = faces(p, 1, 1, 0).top;
  const core = p(1.5, 1.5, 1.5 + LIFT);
  const socketCenter = p(1.5, 1.5, 1);
  const ground = p(2, 2, 0);

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 200 200"
      width={size}
      height={size}
      shapeRendering="geometricPrecision"
      role="img"
      aria-label="Alepha Framework"
      className={`eco-emblem eco-emblem-framework${props.className ? ` ${props.className}` : ""}`}
    >
      <defs>
        <radialGradient id="fw-aura" cx="50%" cy="50%" r="50%">
          <stop
            offset="0%"
            stopColor="var(--emblem-aura)"
            stopOpacity="var(--emblem-aura-opacity)"
          />
          <stop
            offset="60%"
            stopColor="var(--emblem-aura)"
            stopOpacity="0.04"
          />
          <stop offset="100%" stopColor="var(--emblem-aura)" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="fw-glow" cx="50%" cy="50%" r="50%">
          <stop
            offset="0%"
            stopColor="var(--emblem-accent)"
            stopOpacity="0.9"
          />
          <stop
            offset="45%"
            stopColor="var(--emblem-accent)"
            stopOpacity="0.32"
          />
          <stop
            offset="100%"
            stopColor="var(--emblem-accent)"
            stopOpacity="0"
          />
        </radialGradient>
        <linearGradient id="fw-top" x1="0" y1="0" x2="0.2" y2="1">
          <stop offset="0%" stopColor="var(--emblem-t1)" />
          <stop offset="100%" stopColor="var(--emblem-t2)" />
        </linearGradient>
        <linearGradient id="fw-left" x1="0" y1="0" x2="0.6" y2="1">
          <stop offset="0%" stopColor="var(--emblem-t2)" />
          <stop offset="100%" stopColor="var(--emblem-t3)" />
        </linearGradient>
        <linearGradient id="fw-right" x1="0" y1="0" x2="0.7" y2="1">
          <stop offset="0%" stopColor="var(--emblem-t3)" />
          <stop offset="100%" stopColor="var(--emblem-t4)" />
        </linearGradient>
        <linearGradient id="fw-beam" x1="0" y1="1" x2="0" y2="0">
          <stop
            offset="0%"
            stopColor="var(--emblem-accent)"
            stopOpacity="0.34"
          />
          <stop
            offset="100%"
            stopColor="var(--emblem-accent)"
            stopOpacity="0"
          />
        </linearGradient>
        <filter id="fw-soft" x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="4.5" />
        </filter>
      </defs>

      <circle cx="100" cy="100" r="96" fill="url(#fw-aura)" />

      {/* Contact shadow on the ground */}
      <ellipse
        cx={ground[0]}
        cy={ground[1] + 5}
        rx="50"
        ry="8"
        fill="var(--emblem-shadow)"
        filter="url(#fw-soft)"
      />

      <g>
        {STACK.map((cube) => (
          <Cube
            key={cube.at.join("-")}
            p={p}
            at={cube.at}
            traces={cube.traces}
          />
        ))}
      </g>

      {/* The socket, lit from inside, and the light it throws upward */}
      <g className="emblem-core">
        <ellipse
          cx={socketCenter[0]}
          cy={socketCenter[1]}
          rx="20"
          ry="11"
          fill="url(#fw-glow)"
        />
        <polygon
          points={pts([
            onFace(socket, 0.2, 0.2),
            onFace(socket, 0.8, 0.2),
            onFace(socket, 0.8, 0.8),
            onFace(socket, 0.2, 0.8),
          ])}
          fill="var(--emblem-accent)"
          fillOpacity="0.2"
          stroke="var(--emblem-accent)"
          strokeWidth="1"
          strokeLinejoin="round"
        />
        <polygon
          points={pts([
            p(1, 2, 1),
            p(2, 2, 1),
            p(2, 1, 1),
            p(2, 1, 1 + LIFT),
            p(2, 2, 1 + LIFT),
            p(1, 2, 1 + LIFT),
          ])}
          fill="url(#fw-beam)"
        />
      </g>

      {/* The last primitive, a glass block hovering over its socket */}
      <g className="emblem-cube-crown">
        <circle
          className="emblem-core"
          cx={core[0]}
          cy={core[1]}
          r="19"
          fill="url(#fw-glow)"
        />
        <Cube
          p={p}
          at={[1, 1, 1 + LIFT]}
          traces={["top"]}
          glass
          weight={1.45}
        />
        <circle cx={core[0]} cy={core[1]} r="3.2" fill="var(--emblem-accent)" />
        <circle
          cx={core[0] - 1}
          cy={core[1] - 1}
          r="1.1"
          fill="var(--emblem-glint)"
        />
      </g>

      {/* A stray primitive drifting in */}
      <g className="emblem-cube-sat">
        <path
          d="M 132 76 Q 148 72 158 66"
          fill="none"
          stroke="var(--emblem-stroke)"
          strokeOpacity="0.35"
          strokeWidth="0.8"
          strokeDasharray="1.5 3"
          strokeLinecap="round"
        />
        <Cube p={sat} at={[0, 0, 0]} weight={0.9} />
      </g>

      <g className="emblem-motes" fill="var(--emblem-node)">
        <circle cx="40" cy="74" r="1.3" className="emblem-mote-a" />
        <circle cx="58" cy="46" r="0.9" className="emblem-mote-b" />
        <circle cx="128" cy="34" r="1.2" className="emblem-mote-c" />
        <circle cx="170" cy="104" r="1" className="emblem-mote-a" />
        <circle cx="34" cy="122" r="0.9" className="emblem-mote-c" />
        <circle cx="158" cy="150" r="1.1" className="emblem-mote-b" />
      </g>
    </svg>
  );
};

export default FrameworkEmblem;
