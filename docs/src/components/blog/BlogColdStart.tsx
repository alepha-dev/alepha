import { IconClock } from "@tabler/icons-react";

interface ColdNode {
  id: string;
  x: number;
  y: number;
  /** The classes it needs. */
  needs?: string[];
}

const WIDTH = { entry: 92, service: 84, base: 74 };
const HEIGHT = 26;

/** A small app's classes: what a request can enter by, then what those need. */
const NODES: Array<ColdNode & { kind: keyof typeof WIDTH }> = [
  { id: "HomePage", kind: "entry", x: 6, y: 8, needs: ["Bookings"] },
  {
    id: "AdminPage",
    kind: "entry",
    x: 6,
    y: 46,
    needs: ["Shop", "Payments"],
  },
  { id: "BookingApi", kind: "entry", x: 6, y: 84, needs: ["Bookings"] },
  { id: "ShopApi", kind: "entry", x: 6, y: 122, needs: ["Shop"] },
  {
    id: "McpTools",
    kind: "entry",
    x: 6,
    y: 160,
    needs: ["Bookings", "Payments"],
  },
  {
    id: "ReminderJob",
    kind: "entry",
    x: 6,
    y: 198,
    needs: ["Bookings", "Mailer"],
  },
  { id: "Shop", kind: "service", x: 138, y: 27, needs: ["Database"] },
  { id: "Payments", kind: "service", x: 138, y: 77, needs: ["Database"] },
  { id: "Bookings", kind: "service", x: 138, y: 129, needs: ["Database"] },
  { id: "Mailer", kind: "service", x: 138, y: 179 },
  { id: "Database", kind: "base", x: 260, y: 103 },
];

const byId = new Map(NODES.map((node) => [node.id, node]));

/** A class and everything it needs, down to the last one. */
const reach = (id: string, seen = new Set<string>()): Set<string> => {
  if (seen.has(id)) return seen;
  seen.add(id);
  for (const need of byId.get(id)?.needs ?? []) reach(need, seen);
  return seen;
};

const ALL = new Set(NODES.map((node) => node.id));
const TICKED = reach("ReminderJob");

const Graph = (props: { title: string; lit: Set<string> }) => {
  const edges = NODES.flatMap((from) =>
    (from.needs ?? []).map((need) => ({ from, to: byId.get(need)! })),
  );
  const isLit = (id: string) => (props.lit.has(id) ? " is-lit" : "");

  return (
    <div className="eco-cold-panel">
      <div className="eco-cold-head">
        <strong>{props.title}</strong>
        <span>
          {props.lit.size} / {NODES.length} classes
        </span>
      </div>
      <svg
        viewBox="0 0 340 232"
        role="img"
        aria-label={`${props.title}: ${[...props.lit].join(", ")}`}
      >
        {edges.map(({ from, to }) => {
          const x = from.x + WIDTH[from.kind];
          const y = from.y + HEIGHT / 2;
          const end = to.y + HEIGHT / 2;
          const middle = (x + to.x) / 2;
          return (
            <path
              key={`${from.id}-${to.id}`}
              className={`eco-cold-edge${isLit(from.id)}`}
              d={`M${x} ${y}C${middle} ${y} ${middle} ${end} ${to.x} ${end}`}
            />
          );
        })}
        {NODES.map((node) => (
          <g key={node.id} className={`eco-cold-node${isLit(node.id)}`}>
            <rect
              x={node.x}
              y={node.y}
              width={WIDTH[node.kind]}
              height={HEIGHT}
              rx={7}
            />
            <text x={node.x + WIDTH[node.kind] / 2} y={node.y + HEIGHT / 2}>
              {node.id}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
};

/** The same cron tick twice: every class created, then only the job's own. */
export const BlogColdStart = (props: { caption: string }) => (
  <figure className="eco-blog-figure">
    <div className="eco-cold">
      <div className="eco-cold-tick">
        <IconClock size={15} stroke={1.8} aria-hidden="true" />
        <code>*/5 * * * *</code> ReminderJob
      </div>
      <div className="eco-cold-panels">
        <Graph title="Before" lit={ALL} />
        <Graph title="After" lit={TICKED} />
      </div>
    </div>
    <figcaption className="eco-blog-caption">{props.caption}</figcaption>
  </figure>
);
