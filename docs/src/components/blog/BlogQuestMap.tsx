import {
  IconArrowsMinimize,
  IconCheck,
  IconMinus,
  IconPlus,
  IconX,
} from "@tabler/icons-react";
import { ClientOnly } from "alepha/react";
import { type PointerEvent, useEffect, useMemo, useRef, useState } from "react";

import {
  QUEST_MAP,
  type QuestMapCard,
  type QuestMapCluster,
} from "./questMapData.ts";

const CARD_W = 272;
const CARD_H = 104;
const HEADER = 44;
/** The closest a reader may zoom in: cards at one and a half times their size. */
const MAX_ZOOM = 1.5;

const STATE_LABEL: Record<string, string> = {
  done: "Done",
  running: "Running",
  ready: "Ready",
  waiting: "Waiting",
  shelved: "Shelved",
  draft: "Draft",
};

/** One colour per area, picked in order of appearance, like Lore's area dots. */
const AREA_HUES = [152, 210, 268, 32, 340, 188, 96, 236, 12, 300, 60, 124];

interface View {
  x: number;
  y: number;
  w: number;
  h: number;
}

const FULL: View = {
  x: -40,
  y: -40,
  w: QUEST_MAP.width + 80,
  h: QUEST_MAP.height + 80,
};

/**
 * Where the map opens: the first root column and the epic most others depend
 * on, fanning out to its dependents. The whole map is one click away.
 */
const START: View = { x: -40, y: 2700, w: 4100, h: 3100 };

const LOREM = [
  "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.",
  "Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat.",
  "Duis aute irure dolor in reprehenderit in voluptate velit esse cillum dolore eu fugiat nulla pariatur.",
  "Excepteur sint occaecat cupidatat non proident, sunt in culpa qui officia deserunt mollit anim id est laborum.",
];

const OBJECTIVES = [
  "Lorem ipsum dolor sit amet",
  "Consectetur adipiscing elit",
  "Sed do eiusmod tempor incididunt",
  "Ut labore et dolore magna aliqua",
  "Quis nostrud exercitation ullamco",
  "Duis aute irure dolor in reprehenderit",
];

/**
 * What a quest holds, in placeholder text: a description and objectives,
 * ticked as far as its state goes. Picked from the quest's number, so a
 * quest reads the same every time it opens.
 */
const questBody = (card: QuestMapCard) => {
  const [, , id, , , state] = card;
  const count = 3 + (id % 3);
  const objectives = Array.from(
    { length: count },
    (_, index) => OBJECTIVES[(id + index) % OBJECTIVES.length],
  );
  const done =
    state === "done" ? count : state === "running" ? Math.ceil(count / 2) : 0;
  return {
    description: [LOREM[id % LOREM.length], LOREM[(id + 1) % LOREM.length]],
    objectives: objectives.map((text, index) => ({
      text,
      done: index < done,
    })),
  };
};

const QuestDialog = (props: { card: QuestMapCard; onClose: () => void }) => {
  const [, , id, title, area, state] = props.card;
  const body = questBody(props.card);
  const met = body.objectives.filter((objective) => objective.done).length;
  return (
    <div
      className="eco-qmap-dialog-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) props.onClose();
      }}
    >
      <div
        className="eco-qmap-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="eco-qmap-dialog-title"
      >
        <div className="eco-qmap-dialog-head">
          <span className="eco-qmap-dialog-meta">
            <span className="eco-qmap-mono">#{id}</span>
            {area ? <span>{area}</span> : null}
            <span className={`eco-qmap-dialog-state is-${state}`}>
              {STATE_LABEL[state] ?? state}
            </span>
          </span>
          <button
            type="button"
            aria-label="Close"
            className="eco-qmap-dialog-close"
            onClick={props.onClose}
          >
            <IconX size={16} />
          </button>
        </div>
        <h4 id="eco-qmap-dialog-title">{title}</h4>
        {body.description.map((text) => (
          <p key={text}>{text}</p>
        ))}
        <div className="eco-qmap-dialog-objectives">
          <span>
            Objectives{" "}
            <span className="eco-qmap-mono">
              {met}/{body.objectives.length}
            </span>
          </span>
          <ul>
            {body.objectives.map((objective) => (
              <li
                key={objective.text}
                className={objective.done ? "is-done" : undefined}
              >
                <span className="eco-qmap-check">
                  {objective.done ? <IconCheck size={12} stroke={3} /> : null}
                </span>
                {objective.text}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
};

/** A title cut into the lines a card holds, the last one ellipsed. */
const wrap = (text: string, max = 31, lines = 3): string[] => {
  const out: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    if ((line ? `${line} ${word}` : word).length > max && line) {
      out.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) out.push(line);
  if (out.length > lines) {
    const kept = out.slice(0, lines);
    kept[lines - 1] = `${kept[lines - 1].slice(0, max - 1)}…`;
    return kept;
  }
  return out;
};

const Cluster = (props: {
  cluster: QuestMapCluster;
  hueOf: (area: string) => number;
}) => {
  const { cluster } = props;
  const done = cluster.cards.filter((card) => card[5] === "done").length;
  const total = cluster.cards.filter((card) => card[5] !== "shelved").length;
  return (
    <g>
      <rect
        x={cluster.x}
        y={cluster.y}
        width={cluster.w}
        height={cluster.h}
        rx={14}
        className="eco-qmap-cluster"
      />
      <line
        x1={cluster.x}
        x2={cluster.x + cluster.w}
        y1={cluster.y + HEADER}
        y2={cluster.y + HEADER}
        className="eco-qmap-divider"
      />
      <text x={cluster.x + 16} y={cluster.y + 28} className="eco-qmap-epic">
        {cluster.number !== null ? (
          <>
            <tspan className="eco-qmap-mono">#E{cluster.number}</tspan>
            <tspan className="eco-qmap-muted"> - </tspan>
            {cluster.title}
          </>
        ) : (
          <tspan className="eco-qmap-mono eco-qmap-muted">NO EPIC</tspan>
        )}
      </text>
      <text
        x={cluster.x + cluster.w - 16}
        y={cluster.y + 28}
        className="eco-qmap-count"
      >
        {done}/{total}
      </text>
      {cluster.edges.map((edge) => (
        <path key={edge} d={edge} className="eco-qmap-edge" />
      ))}
      {cluster.cards.map(([x, y, id, title, area, state]) => (
        <g
          key={id}
          transform={`translate(${x} ${y})`}
          data-card={id}
          className="eco-qmap-card-hit"
        >
          <rect
            width={CARD_W}
            height={CARD_H}
            rx={10}
            className={`eco-qmap-card is-${state}`}
          />
          <rect
            width={CARD_W}
            height={3}
            rx={1.5}
            className={`eco-qmap-bar is-${state}`}
          />
          <text x={14} y={24} className="eco-qmap-meta">
            #{id}
          </text>
          {area ? (
            <>
              <circle
                cx={62}
                cy={20}
                r={4}
                style={{ fill: `hsl(${props.hueOf(area)} 62% 52%)` }}
              />
              <text x={72} y={24} className="eco-qmap-meta">
                {area}
              </text>
            </>
          ) : null}
          <text x={CARD_W - 14} y={24} className={`eco-qmap-state is-${state}`}>
            {STATE_LABEL[state] ?? state}
          </text>
          <text x={14} y={50} className="eco-qmap-title">
            {wrap(title).map((line, index) => (
              <tspan key={line} x={14} dy={index === 0 ? 0 : 19}>
                {line}
              </tspan>
            ))}
          </text>
        </g>
      ))}
    </g>
  );
};

/**
 * A release's questline map, drawn the way Lore's release Flow draws it: one
 * box per epic holding its questlines, the boxes placed by what they depend
 * on. Dragging pans it; the buttons, a pinch or Ctrl and the wheel zoom it.
 * The page's own scroll is left alone.
 */
export const BlogQuestMap = (props: { caption: string }) => {
  const [view, setView] = useState<View>(START);
  const svgRef = useRef<SVGSVGElement>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<number | null>(null);
  /** The card a press started on, opened if the press ends where it began. */
  const press = useRef<{ id: number; x: number; y: number } | null>(null);
  const [open, setOpen] = useState<QuestMapCard | null>(null);
  const cards = useMemo(
    () =>
      new Map(
        QUEST_MAP.clusters.flatMap((cluster) =>
          cluster.cards.map((card) => [card[2], card] as const),
        ),
      ),
    [],
  );

  const hueOf = useMemo(() => {
    const areas = new Map<string, number>();
    for (const cluster of QUEST_MAP.clusters) {
      for (const card of cluster.cards) {
        if (card[4] && !areas.has(card[4])) {
          areas.set(card[4], AREA_HUES[areas.size % AREA_HUES.length]);
        }
      }
    }
    return (area: string) => areas.get(area) ?? 210;
  }, []);

  const stats = useMemo(() => {
    const cards = QUEST_MAP.clusters.flatMap((cluster) => cluster.cards);
    return {
      total: cards.length,
      done: cards.filter((card) => card[5] === "done").length,
      areas: new Set(cards.map((card) => card[4]).filter(Boolean)).size,
    };
  }, []);

  /** Screen pixels per map unit, and where the map's origin sits on screen. */
  const frame = (current: View) => {
    const box = svgRef.current?.getBoundingClientRect();
    if (!box) return null;
    const scale = Math.min(box.width / current.w, box.height / current.h);
    return {
      box,
      scale,
      left: box.left + (box.width - current.w * scale) / 2,
      top: box.top + (box.height - current.h * scale) / 2,
    };
  };

  /** Zoom by `factor` around a screen point, the map's centre by default. */
  const zoom = (factor: number, at?: { x: number; y: number }) => {
    setView((current) => {
      const f = frame(current);
      if (!f) return current;
      const minScale = Math.min(f.box.width / FULL.w, f.box.height / FULL.h);
      const next = Math.min(MAX_ZOOM, Math.max(minScale, f.scale * factor));
      const ratio = f.scale / next;
      const px = at?.x ?? f.box.left + f.box.width / 2;
      const py = at?.y ?? f.box.top + f.box.height / 2;
      const mx = current.x + (px - f.left) / f.scale;
      const my = current.y + (py - f.top) / f.scale;
      // Width and height track the box's own aspect once zoomed in, so the
      // map fills the frame instead of staying letterboxed.
      const w = f.box.width / next;
      const h = f.box.height / next;
      if (ratio === 1 && w === current.w) return current;
      return {
        x: mx - (px - f.box.left) / next,
        y: my - (py - f.box.top) / next,
        w,
        h,
      };
    });
  };

  const onPointerDown = (event: PointerEvent<SVGSVGElement>) => {
    const hit = (event.target as Element).closest("[data-card]");
    press.current = hit
      ? {
          id: Number(hit.getAttribute("data-card")),
          x: event.clientX,
          y: event.clientY,
        }
      : null;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
    });
  };

  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const last = pointers.current.get(event.pointerId);
    if (!last) return;
    const point = { x: event.clientX, y: event.clientY };
    pointers.current.set(event.pointerId, point);

    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      const distance = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinch.current) {
        zoom(distance / pinch.current, {
          x: (a.x + b.x) / 2,
          y: (a.y + b.y) / 2,
        });
      }
      pinch.current = distance;
      return;
    }

    setView((current) => {
      const f = frame(current);
      if (!f) return current;
      return {
        ...current,
        x: current.x - (point.x - last.x) / f.scale,
        y: current.y - (point.y - last.y) / f.scale,
      };
    });
  };

  const onPointerUp = (event: PointerEvent<SVGSVGElement>) => {
    const started = press.current;
    press.current = null;
    if (
      started &&
      event.type === "pointerup" &&
      pointers.current.size === 1 &&
      Math.hypot(event.clientX - started.x, event.clientY - started.y) < 5
    ) {
      setOpen(cards.get(started.id) ?? null);
    }
    pointers.current.delete(event.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
  };

  // A trackpad pinch arrives as a wheel with Ctrl held, and only a listener
  // that is not passive may keep the browser from zooming the page with it.
  // A plain wheel scrolls the page, as a reader expects.
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  // The frame's size, for the zoom readout: a box the browser measures.
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const observer = new ResizeObserver(([entry]) => {
      setSize({ w: entry.contentRect.width, h: entry.contentRect.height });
    });
    observer.observe(svg);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(null);
    };
    window.addEventListener("keydown", onKey);
    const onWheel = (event: globalThis.WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      zoomRef.current(Math.exp(-event.deltaY / 200), {
        x: event.clientX,
        y: event.clientY,
      });
    };
    svg.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      observer.disconnect();
      window.removeEventListener("keydown", onKey);
      svg.removeEventListener("wheel", onWheel);
    };
  }, []);

  const percent = size
    ? Math.round(Math.min(size.w / view.w, size.h / view.h) * 100)
    : null;

  return (
    <figure className="eco-blog-figure">
      <div className="eco-qmap">
        <div className="eco-qmap-head">
          <span className="eco-qmap-stats">
            <strong>{stats.total}</strong> quests
            <span className="eco-qmap-dot" />
            <strong>{stats.done}</strong> done
            <span className="eco-qmap-sep" />
            <strong>{stats.areas}</strong> areas
          </span>
          <span className="eco-qmap-tools">
            <button
              type="button"
              aria-label="Zoom out"
              onClick={() => zoom(1 / 1.5)}
            >
              <IconMinus size={15} />
            </button>
            <span className="eco-qmap-zoom">
              {percent !== null ? `${percent}%` : ""}
            </span>
            <button
              type="button"
              aria-label="Zoom in"
              onClick={() => zoom(1.5)}
            >
              <IconPlus size={15} />
            </button>
            <button
              type="button"
              aria-label="Fit the whole map"
              onClick={() => setView(FULL)}
            >
              <IconArrowsMinimize size={15} />
            </button>
          </span>
        </div>
        <svg
          ref={svgRef}
          viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
          className="eco-qmap-board"
          role="img"
          aria-label={`A questline map: ${stats.total} quests in ${QUEST_MAP.clusters.length - 1} epics, linked by what they depend on`}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        >
          {/* Drawn in the browser only: on the server the cards would put some
              250 near-identical quest titles into the page's HTML, which a
              search engine reads as repeated text in the middle of the post. */}
          <ClientOnly>
            {QUEST_MAP.edges.map((edge) => (
              <path key={edge} d={edge} className="eco-qmap-link" />
            ))}
            {QUEST_MAP.clusters.map((cluster) => (
              <Cluster
                key={`${cluster.number}-${cluster.x}-${cluster.y}`}
                cluster={cluster}
                hueOf={hueOf}
              />
            ))}
          </ClientOnly>
        </svg>
        {open ? (
          <QuestDialog card={open} onClose={() => setOpen(null)} />
        ) : null}
      </div>
      <figcaption className="eco-blog-caption">{props.caption}</figcaption>
    </figure>
  );
};
