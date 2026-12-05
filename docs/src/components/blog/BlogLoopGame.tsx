import {
  IconChecklist,
  IconCode,
  IconGitPullRequest,
  IconMessageCircle,
  IconRobot,
  IconSailboat,
} from "@tabler/icons-react";
import { type KeyboardEvent, useState } from "react";

// -----------------------------------------------------------------------------
// Grid

/** Openings of a tile, one bit per side, clockwise from the top. */
const N = 1;
const E = 2;
const S = 4;
const W = 8;

const SIDES = [
  { bit: N, dx: 0, dy: -1, opposite: S },
  { bit: E, dx: 1, dy: 0, opposite: W },
  { bit: S, dx: 0, dy: 1, opposite: N },
  { bit: W, dx: -1, dy: 0, opposite: E },
];

/** A quarter turn clockwise: the top opening becomes the right one. */
const turn = (mask: number, times: number): number => {
  let out = mask;
  for (let i = 0; i < ((times % 4) + 4) % 4; i++) {
    out = ((out << 1) | (out >> 3)) & 15;
  }
  return out;
};

const COLS = 7;
const ROWS = 4;
const CELL = 84;

type StationIcon = typeof IconRobot;

interface Station {
  label: string;
  icon: StationIcon;
  mask: number;
}

interface Pipe {
  /** The shape before any turn: a straight (N|S), a corner (N|E) or a tee. */
  base: number;
  /** The openings that close the loop, for the tiles on it. */
  goal?: number;
  /** Quarter turns from the base at the start, fixed so the server and the browser agree. */
  start: number;
}

type Tile = { station: Station } | { pipe: Pipe };

const STRAIGHT = N | S;
const CORNER = N | E;
const TEE = N | E | S;

/** The turns that bring `base` onto `goal`. */
const turnsTo = (base: number, goal: number): number => {
  for (let t = 0; t < 4; t++) if (turn(base, t) === goal) return t;
  return 0;
};

/** A tile of the loop, scrambled by `offset` quarter turns. */
const loop = (goal: number, offset: number): Tile => {
  const base = goal === (N | S) || goal === (E | W) ? STRAIGHT : CORNER;
  return { pipe: { base, goal, start: turnsTo(base, goal) + offset } };
};

const decoy = (base: number, start: number): Tile => ({
  pipe: { base, start },
});

const station = (label: string, icon: StationIcon, mask: number): Tile => ({
  station: { label, icon, mask },
});

/**
 * The board, row by row. The loop runs Feedback, Triage, Quest, Work, Pull
 * request, Deploy and back to Feedback, around the edge with one detour
 * through the middle; the other tiles lead nowhere.
 */
const BOARD: Tile[][] = [
  [
    loop(E | S, 1),
    station("Triage", IconRobot, E | W),
    loop(E | W, 1),
    station("Quest", IconChecklist, E | W),
    loop(E | W, 3),
    station("Work", IconCode, E | W),
    loop(S | W, 2),
  ],
  [
    station("Feedback", IconMessageCircle, N | S),
    decoy(CORNER, 1),
    decoy(STRAIGHT, 0),
    decoy(TEE, 2),
    decoy(CORNER, 3),
    decoy(STRAIGHT, 1),
    loop(N | S, 1),
  ],
  [
    loop(N | S, 3),
    decoy(TEE, 1),
    loop(E | S, 2),
    loop(E | W, 1),
    loop(S | W, 3),
    decoy(CORNER, 2),
    loop(N | S, 1),
  ],
  [
    loop(E | N, 2),
    station("Deploy", IconSailboat, E | W),
    loop(N | W, 1),
    decoy(CORNER, 0),
    loop(N | E, 3),
    station("Pull request", IconGitPullRequest, E | W),
    loop(N | W, 2),
  ],
];

/** Where the flow starts. */
const SOURCE = { x: 0, y: 1 };

/** The loop's cells in flow order, for the stream drawn once it closes. */
const CYCLE: Array<[number, number]> = [
  [0, 1],
  [0, 0],
  [1, 0],
  [2, 0],
  [3, 0],
  [4, 0],
  [5, 0],
  [6, 0],
  [6, 1],
  [6, 2],
  [6, 3],
  [5, 3],
  [4, 3],
  [4, 2],
  [3, 2],
  [2, 2],
  [2, 3],
  [1, 3],
  [0, 3],
  [0, 2],
];

/** The header, by how many stations the flow reaches: your job, fading. */
const MOODS = [
  "You still have a job.",
  "Your manager has questions.",
  "Your standup gets shorter.",
  "Someone is clearing your desk.",
  "HR booked a meeting.",
  "One pipe from the exit.",
];

const FIRED = "Congratulations, you're fired!";

const startTurns = (): number[][] =>
  BOARD.map((row) => row.map((tile) => ("pipe" in tile ? tile.pipe.start : 0)));

const maskAt = (turns: number[][], x: number, y: number): number => {
  const tile = BOARD[y][x];
  return "station" in tile
    ? tile.station.mask
    : turn(tile.pipe.base, turns[y][x]);
};

/** Every tile the flow reaches from the source, through openings that meet. */
const flowFrom = (turns: number[][]): boolean[][] => {
  const lit = BOARD.map((row) => row.map(() => false));
  const queue = [SOURCE];
  lit[SOURCE.y][SOURCE.x] = true;
  while (queue.length > 0) {
    const at = queue.shift() as { x: number; y: number };
    const mask = maskAt(turns, at.x, at.y);
    for (const side of SIDES) {
      if (!(mask & side.bit)) continue;
      const x = at.x + side.dx;
      const y = at.y + side.dy;
      if (x < 0 || y < 0 || x >= COLS || y >= ROWS || lit[y][x]) continue;
      if (!(maskAt(turns, x, y) & side.opposite)) continue;
      lit[y][x] = true;
      queue.push({ x, y });
    }
  }
  return lit;
};

const isClosed = (turns: number[][]): boolean =>
  BOARD.every((row, y) =>
    row.every((tile, x) =>
      "pipe" in tile && tile.pipe.goal !== undefined
        ? turn(tile.pipe.base, turns[y][x]) === tile.pipe.goal
        : true,
    ),
  );

// -----------------------------------------------------------------------------
// Drawing

const HALF = CELL / 2;

/** The arms of a shape, drawn pointing up, right, down and left. */
const Arms = (props: { mask: number; className: string }) => (
  <>
    {props.mask & N ? (
      <line x1={0} y1={0} x2={0} y2={-HALF} className={props.className} />
    ) : null}
    {props.mask & E ? (
      <line x1={0} y1={0} x2={HALF} y2={0} className={props.className} />
    ) : null}
    {props.mask & S ? (
      <line x1={0} y1={0} x2={0} y2={HALF} className={props.className} />
    ) : null}
    {props.mask & W ? (
      <line x1={0} y1={0} x2={-HALF} y2={0} className={props.className} />
    ) : null}
  </>
);

const streamPath = CYCLE.map(
  ([x, y], index) =>
    `${index === 0 ? "M" : "L"}${x * CELL + HALF} ${y * CELL + HALF}`,
).join(" ");

/**
 * The agent loop as a pipe puzzle: turning a pipe a quarter turn per click,
 * the reader connects Feedback through Triage, Quest, Work, Pull request and
 * Deploy back to Feedback. The flow lights every tile it reaches as it goes,
 * and once the loop closes it streams around for good.
 */
export const BlogLoopGame = (props: { caption: string }) => {
  const [turns, setTurns] = useState(startTurns);
  const [moves, setMoves] = useState(0);
  const lit = flowFrom(turns);
  const closed = isClosed(turns);

  const rotate = (x: number, y: number) => {
    if (closed) return;
    setTurns((prev) =>
      prev.map((row, ry) =>
        row.map((value, rx) => (rx === x && ry === y ? value + 1 : value)),
      ),
    );
    setMoves((value) => value + 1);
  };

  const shuffle = () => {
    let next = startTurns();
    do {
      next = next.map((row) =>
        row.map((value) => value + Math.floor(Math.random() * 4)),
      );
    } while (isClosed(next));
    setTurns(next);
    setMoves(0);
  };

  const onKey = (event: KeyboardEvent, x: number, y: number) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      rotate(x, y);
    }
  };

  const reached = CYCLE.filter(([x, y]) => lit[y][x]).length;
  const stations = BOARD.flat().filter(
    (tile, index) =>
      "station" in tile && lit[Math.floor(index / COLS)][index % COLS],
  ).length;

  return (
    <figure className="eco-blog-figure">
      <div className={`eco-loop${closed ? " is-closed" : ""}`}>
        <div className="eco-loop-head">
          <span className="eco-loop-title">
            <span className="eco-loop-status">Employment status:</span>{" "}
            {closed ? FIRED : MOODS[stations - 1]}
          </span>
          <span className="eco-loop-meta">
            <span>
              {closed ? `${moves} turns` : `${reached} / ${CYCLE.length}`}
            </span>
            <button type="button" className="eco-loop-reset" onClick={shuffle}>
              Shuffle
            </button>
          </span>
        </div>
        <svg
          viewBox={`0 0 ${COLS * CELL} ${ROWS * CELL}`}
          className="eco-loop-board"
          role="group"
          aria-label="A pipe puzzle: Feedback, Triage, Quest, Work, Pull request, Deploy, and back to Feedback"
        >
          {BOARD.map((row, y) =>
            row.map((tile, x) => {
              const cx = x * CELL + HALF;
              const cy = y * CELL + HALF;
              const on = lit[y][x];
              if ("station" in tile) {
                return (
                  <g
                    key={`${x}-${y}`}
                    transform={`translate(${cx} ${cy})`}
                    className={`eco-loop-station${on ? " is-on" : ""}`}
                  >
                    <Arms mask={tile.station.mask} className="eco-loop-track" />
                    <Arms mask={tile.station.mask} className="eco-loop-water" />
                  </g>
                );
              }
              const label = `Pipe, column ${x + 1}, row ${y + 1}: turn it`;
              return (
                <g
                  key={`${x}-${y}`}
                  transform={`translate(${cx} ${cy})`}
                  className={`eco-loop-pipe${on ? " is-on" : ""}`}
                  role="button"
                  tabIndex={closed ? -1 : 0}
                  aria-label={label}
                  onClick={() => rotate(x, y)}
                  onKeyDown={(event) => onKey(event, x, y)}
                >
                  <rect
                    x={-HALF + 3}
                    y={-HALF + 3}
                    width={CELL - 6}
                    height={CELL - 6}
                    rx={12}
                    className="eco-loop-cell"
                  />
                  <g
                    className="eco-loop-spin"
                    style={{ transform: `rotate(${turns[y][x] * 90}deg)` }}
                  >
                    <Arms mask={tile.pipe.base} className="eco-loop-track" />
                    <Arms mask={tile.pipe.base} className="eco-loop-water" />
                    <circle r={6} className="eco-loop-joint" />
                  </g>
                </g>
              );
            }),
          )}
          {closed ? (
            <path d={`${streamPath} Z`} className="eco-loop-stream" />
          ) : null}
          {BOARD.map((row, y) =>
            row.map((tile, x) => {
              if (!("station" in tile)) return null;
              const Icon = tile.station.icon;
              return (
                <g
                  key={`node-${x}-${y}`}
                  transform={`translate(${x * CELL + HALF} ${y * CELL + HALF})`}
                  className={`eco-loop-station${lit[y][x] ? " is-on" : ""}`}
                >
                  <circle r={21} className="eco-loop-node" />
                  <Icon x={-10} y={-10} size={20} stroke={1.7} />
                  <text y={36} className="eco-loop-label">
                    {tile.station.label}
                  </text>
                </g>
              );
            }),
          )}
        </svg>
      </div>
      <figcaption className="eco-blog-caption">{props.caption}</figcaption>
    </figure>
  );
};
