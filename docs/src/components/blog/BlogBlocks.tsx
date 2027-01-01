import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
  outlineEntry,
} from "@alepha/ui";
import {
  IconArrowRight,
  IconBraces,
  IconBug,
  IconChecklist,
  IconCreditCard,
  IconDatabase,
  IconGitPullRequest,
  IconInfoCircle,
  IconListTree,
  IconMessageCircle,
  IconPackage,
  IconPencil,
  IconRefresh,
  IconRobot,
  IconSailboat,
  IconShieldCheck,
  IconStar,
  IconTag,
  IconTestPipe,
  IconWorld,
} from "@tabler/icons-react";
import { Link } from "alepha/react/router";
import {
  Fragment,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useState,
} from "react";

import { docs, docsHref } from "../../config/docs.ts";
import BayEmblem from "../shared/BayEmblem.tsx";
import LoreFairy from "../shared/fairy/LoreFairy.tsx";
import FrameworkEmblem from "../shared/FrameworkEmblem.tsx";
import { BlogApps } from "./BlogApps.tsx";
import { BlogColdStart } from "./BlogColdStart.tsx";
import {
  type BlogBlock,
  type BlogCoverId,
  type BlogPipelineIcon,
  type BlogTerminalLine,
  blogHeadingId,
} from "./blogData.ts";
import { BlogLaunch } from "./BlogLaunch.tsx";
import { BlogLoopGame } from "./BlogLoopGame.tsx";
import { BlogQuestMap } from "./BlogQuestMap.tsx";
import { BlogSproutFigure } from "./BlogSprout.tsx";
import { BlogTenantTank } from "./BlogTenantTank.tsx";
import { BlogChart } from "./BlogVisuals.tsx";

type Doc = (typeof docs)[number];

/** The docs page a site path leads to, when it leads to one. */
const docAt = (href: string | undefined): Doc | undefined =>
  href ? docs.find((it) => docsHref(it) === href) : undefined;

/**
 * What a `code` span names, when it is not a primitive: the docs page that
 * explains the package, the command or the file.
 */
const CODE_DOCS: Record<string, string> = {
  "alepha build": "/docs/cli-commands-build",
  "alepha compile": "/docs/cli-commands-compile",
  "wrangler.jsonc": "/docs/guides-deployment-cloudflare",
  "vendor()": "/docs/cli-plugins-vendor",
  "alepha/mcp": "/docs/guides-ai-mcp",
  "@alepha/commerce": "/docs/guides-features-commerce",
  "@alepha/capacitor": "/docs/guides-deployment-capacitor",
  "@alepha/desktop": "/docs/guides-deployment-desktop",
};

/**
 * A link into the docs: hovering it shows the page's name and its own
 * one-line summary. A `code` one is drawn as the framework page's `$client`
 * badge, a text one as any other link of the post.
 */
const DocRef = (props: { doc: Doc; code?: boolean; children: ReactNode }) => {
  const trigger = (
    <HoverCardTrigger
      delay={150}
      render={
        <Link
          href={docsHref(props.doc)}
          className={props.code ? "doc-link" : "hero-lead-link"}
        />
      }
    >
      {props.children}
    </HoverCardTrigger>
  );
  return (
    <HoverCard>
      {props.code ? <span className="seam-badge">{trigger}</span> : trigger}
      <HoverCardContent
        side="top"
        className={`eco-blog-ref-card${props.doc.slug.startsWith("reference-") ? "" : " is-page"}`}
      >
        <strong>{props.doc.name}</strong>
        <span>{props.doc.description}</span>
      </HoverCardContent>
    </HoverCard>
  );
};

/**
 * A `code` span. One that names a primitive with a reference page (`$action`),
 * or anything else the docs explain ({@link CODE_DOCS}), links to that page
 * and shows its summary on hover.
 */
const InlineCode = (props: { code: string }) => {
  const doc = /^\$[A-Za-z]+$/.test(props.code)
    ? docs.find((it) => it.slug === `reference-primitives-${props.code}`)
    : docAt(CODE_DOCS[props.code]);
  if (!doc) {
    return <code className="eco-blog-inline-code">{props.code}</code>;
  }
  return (
    <DocRef doc={doc} code>
      {props.code}
    </DocRef>
  );
};

const LINK = /\[([^\]]+)\]\(([^)\s]+)\)/g;

/** A quest giver's yellow mark, drawn where a text says `{!}`. */
const QuestMark = () => (
  <svg
    className="eco-blog-quest-mark"
    viewBox="0 0 12 24"
    aria-hidden="true"
    focusable="false"
  >
    <defs>
      <linearGradient id="eco-quest-gold" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#fff6a8" />
        <stop offset="0.45" stopColor="#ffd60a" />
        <stop offset="1" stopColor="#e89400" />
      </linearGradient>
    </defs>
    <path
      d="M2.6 2.2C2.6 1 4 0.6 6 0.6s3.4 0.4 3.4 1.6L8 15.4c-0.1 0.9-0.9 1.3-2 1.3s-1.9-0.4-2-1.3z"
      fill="url(#eco-quest-gold)"
      stroke="#6b3d00"
      strokeWidth="1"
    />
    <circle
      cx="6"
      cy="20.6"
      r="2.6"
      fill="url(#eco-quest-gold)"
      stroke="#6b3d00"
      strokeWidth="1"
    />
  </svg>
);

/** Text with every `{!}` drawn as a quest mark. */
const MARK = /\{(!|error|feedback|agent|pr|deploy)\}/;

/** An icon set before a word, `{error}feedback`, tinted by what it stands for. */
const WordIcon = (props: { icon: BlogPipelineIcon }) => {
  const Icon = PIPELINE_ICONS[props.icon];
  return (
    <Icon
      className={`eco-blog-word-icon is-${props.icon}`}
      size={16}
      stroke={2}
      aria-hidden="true"
    />
  );
};

const marks = (text: string, key: string): ReactNode[] =>
  text
    .split(MARK)
    .map((chunk, index) =>
      index % 2 === 0 ? (
        chunk
      ) : chunk === "!" ? (
        <QuestMark key={`${key}-m${index}`} />
      ) : (
        <WordIcon key={`${key}-m${index}`} icon={chunk as BlogPipelineIcon} />
      ),
    );

/** Plain text: `**bold**` spans, and quest marks. */
const plain = (text: string, key: string): ReactNode[] =>
  text
    .split("**")
    .flatMap<ReactNode>((chunk, index) =>
      index % 2 === 1
        ? [
            <strong key={`${key}-b${index}`}>
              {marks(chunk, `${key}-b${index}`)}
            </strong>,
          ]
        : marks(chunk, `${key}-t${index}`),
    );

/**
 * Renders a text block's `code` spans (backticks), `[label](href)` links (one
 * into the docs shows the page's summary on hover),
 * `**bold**` phrases, `{!}` quest marks and `{error}`-style word icons.
 */
const Inline = (props: { text: string }) => {
  const parts: ReactNode[] = [];
  props.text.split("`").forEach((part, index) => {
    if (index % 2 === 1) {
      parts.push(<InlineCode key={index} code={part} />);
      return;
    }
    let at = 0;
    for (const match of part.matchAll(LINK)) {
      const start = match.index ?? 0;
      if (start > at)
        parts.push(...plain(part.slice(at, start), `${index}-${at}`));
      const [, label, href] = match;
      const doc = docAt(href);
      parts.push(
        doc ? (
          <DocRef key={`${index}-${start}`} doc={doc}>
            {label}
          </DocRef>
        ) : href.startsWith("/") ? (
          <Link
            key={`${index}-${start}`}
            href={href}
            className="hero-lead-link"
          >
            {label}
          </Link>
        ) : (
          <a
            key={`${index}-${start}`}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="hero-lead-link"
          >
            {label}
          </a>
        ),
      );
      at = start + match[0].length;
    }
    parts.push(
      <Fragment key={`${index}-end`}>
        {plain(part.slice(at), `${index}-end`)}
      </Fragment>,
    );
  });
  return <>{parts}</>;
};

// -----------------------------------------------------------------------------
// Cover

export interface BlogCoverProps {
  id: BlogCoverId;
  caption?: string;
  compact?: boolean;
}

/**
 * The picture at the top of an article, and on its card in the index. The
 * suite cover stages the three products as they are drawn everywhere else:
 * the two emblems and the real fairy.
 */
export const BlogCover = (props: BlogCoverProps) => {
  return (
    <figure className={`eco-blog-figure${props.compact ? " is-compact" : ""}`}>
      <div className="eco-blog-cover-suite">
        <div className="eco-blog-cover-row">
          <FrameworkEmblem size={170} />
          <LoreFairy
            follow
            look="around"
            className="eco-blog-cover-fairy"
            label="Alepha Lore"
          />
          <BayEmblem size={170} />
        </div>
      </div>
      {props.caption ? (
        <figcaption className="eco-blog-caption">{props.caption}</figcaption>
      ) : null}
    </figure>
  );
};

// -----------------------------------------------------------------------------
// Screenshot

interface BlogShotProps {
  base: string;
  alt: string;
  address: string;
  caption: string;
  width: number;
  height: number;
}

/**
 * A real screenshot in a browser frame, in both themes. The swap is CSS, on
 * the site's own `data-theme`, so the header toggle changes the picture too.
 */
const BlogShot = (props: BlogShotProps) => (
  <figure className="eco-blog-figure">
    <div className="eco-blog-shot">
      <div className="eco-blog-shot-bar" aria-hidden="true">
        <span />
        <span />
        <span />
        <em>{props.address}</em>
      </div>
      <img
        src={`${props.base}-light.png`}
        alt={props.alt}
        className="eco-blog-shot-light"
        width={props.width}
        height={props.height}
        loading="lazy"
      />
      <img
        src={`${props.base}-dark.png`}
        alt=""
        aria-hidden="true"
        className="eco-blog-shot-dark"
        width={props.width}
        height={props.height}
        loading="lazy"
      />
    </div>
    <figcaption className="eco-blog-caption">{props.caption}</figcaption>
  </figure>
);

// -----------------------------------------------------------------------------
// Terminal recording

interface BlogTerminalProps {
  title: string;
  lines: BlogTerminalLine[];
  caption: string;
}

/** Characters typed, or lines printed, per tick. */
const TYPE_MS = 34;
const PRINT_MS = 190;
const AFTER_COMMAND_MS = 420;
const REPLAY_MS = 3600;

/**
 * A terminal session that types itself and loops, the way a screen recording
 * would. Every line is in the markup from the start (hidden until its turn),
 * so the block never changes height and reads in full without JavaScript or
 * with reduced motion.
 */
const BlogTerminal = (props: BlogTerminalProps) => {
  const total = props.lines.length;
  // `line` is the line being revealed, `chars` how much of it is typed.
  const [cursor, setCursor] = useState({ line: total, chars: 0 });

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let timer = 0;
    let line = 0;
    let chars = 0;

    const tick = () => {
      if (line >= total) {
        line = 0;
        chars = 0;
        setCursor({ line, chars });
        timer = window.setTimeout(tick, PRINT_MS);
        return;
      }
      const current = props.lines[line];
      if (current.kind === "cmd" && chars < current.text.length) {
        chars += 1;
        setCursor({ line, chars });
        timer = window.setTimeout(
          tick,
          chars === current.text.length ? AFTER_COMMAND_MS : TYPE_MS,
        );
        return;
      }
      line += 1;
      chars = 0;
      setCursor({ line, chars });
      timer = window.setTimeout(tick, line >= total ? REPLAY_MS : PRINT_MS);
    };

    timer = window.setTimeout(tick, 600);
    return () => window.clearTimeout(timer);
  }, [props.lines, total]);

  return (
    <figure className="eco-blog-figure">
      <div className="eco-blog-term">
        <div className="eco-blog-term-bar" aria-hidden="true">
          <span />
          <span />
          <span />
          <em>{props.title}</em>
        </div>
        <pre className="eco-blog-term-body">
          {props.lines.map((item, index) => {
            const done = index < cursor.line;
            const active = index === cursor.line;
            const typing = active && item.kind === "cmd";
            const typed = typing ? item.text.slice(0, cursor.chars) : item.text;
            const rest = typing ? item.text.slice(cursor.chars) : "";
            return (
              <span
                key={index}
                className={`eco-blog-term-line is-${item.kind}${done || typing ? "" : " is-pending"}`}
              >
                {item.kind === "cmd" ? (
                  <span className="eco-blog-term-prompt">$ </span>
                ) : null}
                {typed}
                {typing ? <span className="eco-blog-term-caret" /> : null}
                <span className="eco-blog-term-rest">{rest}</span>
                {"\n"}
              </span>
            );
          })}
        </pre>
      </div>
      <figcaption className="eco-blog-caption">{props.caption}</figcaption>
    </figure>
  );
};

// -----------------------------------------------------------------------------
// Line chart

interface BlogLineChartProps {
  title: string;
  unit: string;
  labels: string[];
  values: number[];
  marker?: { index: number; label: string };
  caption: string;
}

const CHART = {
  width: 680,
  height: 290,
  left: 40,
  right: 26,
  top: 22,
  bottom: 36,
};

/** The smallest "round" ceiling above the data, and the step between ticks. */
const scaleFor = (max: number) => {
  const step =
    [1, 2, 5, 10, 15, 20, 25, 50, 100].find((s) => max / s <= 4) ?? 100;
  return { step, top: Math.ceil(max / step) * step };
};

/**
 * One series over an ordered axis. A single measure on a single scale, so the
 * title names it and there is no legend; the last point carries its value, and
 * a crosshair reads any other one.
 */
const BlogLineChart = (props: BlogLineChartProps) => {
  const [hover, setHover] = useState<number | null>(null);
  const { width, height, left, right, top, bottom } = CHART;
  const plotW = width - left - right;
  const plotH = height - top - bottom;
  const scale = scaleFor(Math.max(...props.values));
  const last = props.values.length - 1;

  const x = (index: number) => left + (plotW * index) / last;
  const y = (value: number) => top + plotH - (plotH * value) / scale.top;

  const line = props.values
    .map((value, index) => `${index === 0 ? "M" : "L"}${x(index)} ${y(value)}`)
    .join(" ");
  const area = `${line} L${x(last)} ${top + plotH} L${x(0)} ${top + plotH} Z`;
  const ticks = Array.from(
    { length: scale.top / scale.step + 1 },
    (_, index) => index * scale.step,
  );

  const onMove = (event: PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const at = ((event.clientX - box.left) / box.width) * width;
    const index = Math.round(((at - left) / plotW) * last);
    setHover(Math.max(0, Math.min(last, index)));
  };

  const shown = hover ?? last;

  return (
    <figure className="eco-blog-figure">
      <div className="eco-blog-chart">
        <div className="eco-blog-chart-title">{props.title}</div>
        <div className="eco-blog-line-wrap">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="eco-blog-line"
            role="img"
            aria-label={`${props.title}: ${props.labels
              .map(
                (label, index) =>
                  `${label} ${props.values[index]}${props.unit}`,
              )
              .join(", ")}`}
            onPointerMove={onMove}
            onPointerLeave={() => setHover(null)}
          >
            {ticks.map((tick) => (
              <g key={tick}>
                <line
                  x1={left}
                  x2={width - right}
                  y1={y(tick)}
                  y2={y(tick)}
                  className={
                    tick === 0 ? "eco-blog-line-base" : "eco-blog-line-grid"
                  }
                />
                <text
                  x={left - 8}
                  y={y(tick) + 4}
                  className="eco-blog-line-tick is-y"
                >
                  {tick}
                  {props.unit}
                </text>
              </g>
            ))}
            {props.labels.map((label, index) => (
              <text
                key={label}
                x={x(index)}
                y={height - 12}
                className={`eco-blog-line-tick is-x${index === shown ? " is-on" : ""}`}
              >
                {label}
              </text>
            ))}

            {props.marker ? (
              <g>
                <line
                  x1={x(props.marker.index)}
                  x2={x(props.marker.index)}
                  y1={top}
                  y2={top + plotH}
                  className="eco-blog-line-marker"
                />
                <text
                  x={x(props.marker.index) + 6}
                  y={top + 10}
                  className="eco-blog-line-note"
                >
                  {props.marker.label}
                </text>
              </g>
            ) : null}

            <path d={area} className="eco-blog-line-area" />
            <path d={line} pathLength={1} className="eco-blog-line-path" />

            {hover !== null ? (
              <line
                x1={x(hover)}
                x2={x(hover)}
                y1={top}
                y2={top + plotH}
                className="eco-blog-line-cross"
              />
            ) : null}
            <circle
              cx={x(shown)}
              cy={y(props.values[shown])}
              r="5"
              className="eco-blog-line-dot"
            />
          </svg>
          <div
            className="eco-blog-line-tip"
            style={{
              left: `${(x(shown) / width) * 100}%`,
              top: `${(y(props.values[shown]) / height) * 100}%`,
            }}
          >
            <strong>
              {props.values[shown]}
              {props.unit}
            </strong>
            <span>{props.labels[shown]}</span>
          </div>
        </div>
      </div>
      <figcaption className="eco-blog-caption">{props.caption}</figcaption>
    </figure>
  );
};

// -----------------------------------------------------------------------------
// Pipeline

const PIPELINE_ICONS: Record<BlogPipelineIcon, typeof IconRobot> = {
  feedback: IconMessageCircle,
  error: IconBug,
  quest: IconChecklist,
  epic: IconListTree,
  agent: IconRobot,
  pr: IconGitPullRequest,
  verify: IconShieldCheck,
  deploy: IconSailboat,
  edit: IconPencil,
  test: IconTestPipe,
  fix: IconRefresh,
  domain: IconWorld,
  request: IconArrowRight,
  context: IconBraces,
  database: IconDatabase,
  release: IconTag,
  package: IconPackage,
  subscription: IconCreditCard,
};

interface BlogPipelineStep {
  icon: BlogPipelineIcon;
  label: string;
  detail: string;
  /** A step an agent job runs, drawn apart from the others. */
  job?: boolean;
  /** How many times the job runs before the dot moves on, counted on the node. */
  repeat?: number;
}

interface BlogPipelineProps {
  steps: Array<
    BlogPipelineStep & {
      /** A second source in the same column, below it, joining the line. */
      or?: BlogPipelineStep;
    }
  >;
  caption: string;
}

/** Pipeline timing: the dot's hop, a step's dwell, the pause before a replay. */
const HOP_MS = 1600;
const DWELL_MS = 900;
const REST_MS = 2000;
/** A job's fake progress: uneven jumps and a stall near the end, like a real one. */
const JOB_PROGRESS = [
  0, 4, 11, 19, 23, 37, 48, 51, 62, 74, 81, 88, 96, 99, 99, 100,
];
const JOB_TICK_MS = 280;

interface PipelineFrame {
  /** Where the dot is: a column (half a column is the gap after it) and a row. */
  col: number;
  row: number;
  /** The node lit: a step's index, or `<index>-or` for its second source. */
  lit: string | null;
  progress: number;
  /** The job's run, from 1, when it runs more than once. */
  round: number;
  /** How long the dot takes to get here; 0 jumps, hidden. */
  ms: number;
  wait: number;
}

/**
 * One run of the dot, from a source to the last step. A step with a second
 * source alternates them run after run, the second one climbing to the line
 * by its elbow.
 */
const pipelineRun = (
  steps: BlogPipelineProps["steps"],
  fromOr: boolean,
): PipelineFrame[] => {
  const frames: PipelineFrame[] = [];
  const at = (
    frame: Omit<PipelineFrame, "progress" | "round"> & {
      progress?: number;
      round?: number;
    },
  ) => frames.push({ progress: -1, round: 0, ...frame });

  if (fromOr) {
    at({ col: 0, row: 1, lit: "0-or", ms: 0, wait: DWELL_MS });
    const leg = HOP_MS / 3;
    at({ col: 0.5, row: 1, lit: null, ms: leg, wait: leg });
    at({ col: 0.5, row: 0, lit: null, ms: leg, wait: leg });
    at({ col: 1, row: 0, lit: null, ms: leg, wait: leg });
  } else {
    at({ col: 0, row: 0, lit: "0", ms: 0, wait: DWELL_MS });
    at({ col: 1, row: 0, lit: null, ms: HOP_MS, wait: HOP_MS });
  }

  for (let index = 1; index < steps.length; index++) {
    const last = index === steps.length - 1;
    if (steps[index].job) {
      const rounds = steps[index].repeat ?? 1;
      for (let round = 1; round <= rounds; round++) {
        for (const progress of JOB_PROGRESS) {
          at({
            col: index,
            row: 0,
            lit: String(index),
            progress,
            round: rounds > 1 ? round : 0,
            ms: 0,
            wait: JOB_TICK_MS,
          });
        }
      }
    }
    at({
      col: index,
      row: 0,
      lit: String(index),
      ms: 0,
      wait: last ? REST_MS : DWELL_MS,
    });
    if (!last) {
      at({ col: index + 1, row: 0, lit: null, ms: HOP_MS, wait: HOP_MS });
    }
  }
  return frames;
};

/**
 * A chain of steps with a dot running through it, each step lighting up as the
 * dot reaches it. At a job step the dot stops and the step counts a fake
 * progress up to 100% before the dot moves on. Every step is in the markup from
 * the start, so the block reads in full without JavaScript or with reduced
 * motion.
 */
const BlogPipeline = (props: BlogPipelineProps) => {
  const total = props.steps.length;
  const alternate = props.steps[0]?.or !== undefined;
  const [frame, setFrame] = useState<PipelineFrame>({
    col: 0,
    row: 0,
    lit: "0",
    progress: -1,
    round: 0,
    ms: 0,
    wait: 0,
  });

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let timer = 0;
    let run = 0;
    let frames = pipelineRun(props.steps, false);
    let index = 0;

    const next = () => {
      if (index >= frames.length) {
        run += 1;
        frames = pipelineRun(props.steps, alternate && run % 2 === 1);
        index = 0;
      }
      const current = frames[index];
      index += 1;
      setFrame(current);
      timer = window.setTimeout(next, current.wait);
    };

    timer = window.setTimeout(next, 600);
    return () => window.clearTimeout(timer);
  }, [props.steps, alternate]);

  const node = (step: BlogPipelineStep, key: string, extra: string) => {
    const Icon = PIPELINE_ICONS[step.icon];
    const active = frame.lit === key;
    const running = active && step.job && frame.progress >= 0;
    return (
      <li
        key={key}
        className={`eco-blog-pipe-step${extra}${step.job ? " is-job" : ""}${active ? " is-active" : ""}`}
      >
        <span className="eco-blog-pipe-node">
          {running ? (
            <span className="eco-blog-pipe-progress">{frame.progress}%</span>
          ) : (
            <Icon size={20} stroke={1.7} />
          )}
          {running && frame.round > 0 ? (
            <span className="eco-blog-pipe-round">×{frame.round}</span>
          ) : null}
        </span>
        <strong>{step.label}</strong>
        <span>{step.detail}</span>
      </li>
    );
  };

  return (
    <figure className="eco-blog-figure">
      <ol
        className={`eco-blog-pipe${alternate ? " has-or" : ""}`}
        style={{ ["--pipe-steps" as string]: total }}
      >
        <span
          className="eco-blog-pipe-dot"
          style={{
            ["--pipe-col" as string]: frame.col,
            ["--pipe-row" as string]: frame.row,
            ["--pipe-ms" as string]: `${frame.ms}ms`,
          }}
          aria-hidden="true"
        />
        {props.steps[0]?.or ? node(props.steps[0].or, "0-or", " is-alt") : null}
        {props.steps.map((step, index) => node(step, String(index), ""))}
      </ol>
      <figcaption className="eco-blog-caption">{props.caption}</figcaption>
    </figure>
  );
};

// -----------------------------------------------------------------------------
// Code

const TOKEN =
  /(\/\/[^\n]*)|("(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`)|\b(import|from|export|const|class|return|new|async|await|this)\b|(\$[a-z][A-Za-z]*)|(^[+-] [^\n]*$)/gm;

/**
 * A code sample with the handful of token kinds an Alepha file needs, using
 * the site's own highlight classes. Small on purpose: the docs highlight at
 * build time, and an article carries three snippets.
 */
const BlogCode = (props: { file: string; code: string }) => {
  const parts = /\.ya?ml$/.test(props.file)
    ? yamlParts(props.code)
    : codeParts(props.code);

  return (
    <div className="eco-blog-code">
      <div className="eco-blog-code-file">{props.file}</div>
      <pre>
        <code className="hljs">{parts}</code>
      </pre>
    </div>
  );
};

/**
 * YAML: comments, quoted strings, keys (a word before `: ` or a line end),
 * then plain scalars, read as numbers, literals or strings. Brackets, braces,
 * commas and the key's colon stay plain.
 */
const YAML_TOKEN =
  /(#[^\n]*)|("(?:[^"\\\n]|\\.)*"|'[^'\n]*')|([\w.-]+)(?=:(?:\s|$))|([^\s[\]{},#"':][^\n[\]{},#]*?)(?=\s*(?:[[\]{},]|#|$))/gm;

const yamlParts = (code: string) => {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const match of code.matchAll(YAML_TOKEN)) {
    const start = match.index ?? 0;
    if (start > at) parts.push(code.slice(at, start));
    const text = match[0];
    const kind = match[1]
      ? "hljs-comment"
      : match[2]
        ? "hljs-string"
        : match[3]
          ? "hljs-attr"
          : /^-?\d+(\.\d+)?$/.test(text)
            ? "hljs-number"
            : /^(true|false|null|~)$/.test(text)
              ? "hljs-literal"
              : "hljs-string";
    parts.push(
      <span key={start} className={kind}>
        {text}
      </span>,
    );
    at = start + text.length;
  }
  parts.push(code.slice(at));
  return parts;
};

const codeParts = (code: string) => {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const match of code.matchAll(TOKEN)) {
    const start = match.index ?? 0;
    if (start > at) parts.push(code.slice(at, start));
    const kind = match[1]
      ? "hljs-comment"
      : match[2]
        ? "hljs-string"
        : match[3]
          ? "hljs-keyword"
          : match[4]
            ? "hljs-title"
            : match[0].startsWith("-")
              ? "hljs-deletion"
              : "hljs-addition";
    parts.push(
      <span key={start} className={kind}>
        {match[0]}
      </span>,
    );
    at = start + match[0].length;
  }
  parts.push(code.slice(at));
  return parts;
};

/**
 * The `#` that appears beside a heading on hover and links to it, as on the
 * docs pages (same `heading-anchor` style).
 */
const HeadingAnchor = (props: { id: string }) => (
  <a href={`#${props.id}`} className="heading-anchor" aria-label="Permalink">
    #
  </a>
);

// -----------------------------------------------------------------------------
// Blocks

/** One block of an article body. */
export const BlogBlockView = (props: { block: BlogBlock }) => {
  const { block } = props;
  switch (block.type) {
    case "p":
      return (
        <p>
          <Inline text={block.text} />
        </p>
      );
    case "h3": {
      const label = block.text.replace(LINK, "$1");
      const id = blogHeadingId(label);
      return (
        <h3
          id={id}
          className="doc-heading eco-blog-h3"
          {...outlineEntry(label, { level: 2 })}
        >
          <HeadingAnchor id={id} />
          <Inline text={block.text} />
        </h3>
      );
    }
    case "h2": {
      const id = blogHeadingId(block.text);
      return (
        <h2 id={id} className="doc-heading" {...outlineEntry(block.text)}>
          <HeadingAnchor id={id} />
          {block.text}
        </h2>
      );
    }
    case "list":
      return (
        <ul className="eco-blog-list">
          {block.items.map((item) => (
            <li key={item}>
              <Inline text={item} />
            </li>
          ))}
        </ul>
      );
    case "note":
      return (
        <aside className="eco-blog-note">
          <IconInfoCircle size={18} stroke={1.75} aria-hidden="true" />
          <div>
            <strong className="eco-blog-note-label">
              {block.label ?? "Note"}
            </strong>
            <p>
              <Inline text={block.text} />
            </p>
          </div>
        </aside>
      );
    case "quote":
      return (
        <blockquote className="eco-blog-quote">
          <p>{block.text}</p>
          <cite>{block.by}</cite>
        </blockquote>
      );
    case "stats":
      return (
        <dl className="eco-blog-stats">
          {block.items.map((item) => (
            <div key={item.label}>
              <dt>{item.label}</dt>
              <dd>{item.value}</dd>
            </div>
          ))}
        </dl>
      );
    case "code":
      return <BlogCode file={block.file} code={block.code} />;
    case "image":
      return block.sprout ? (
        <BlogSproutFigure
          src={block.src}
          alt={block.alt}
          sprout={block.sprout}
        />
      ) : (
        <figure className="eco-blog-figure">
          <div
            className={block.small ? "eco-blog-image-small" : "eco-blog-image"}
          >
            <img
              src={block.src}
              alt={block.alt}
              width={block.width ?? 960}
              height={block.height ?? 600}
              loading="lazy"
            />
          </div>
          {block.caption ? (
            <figcaption className="eco-blog-caption">
              {block.caption}
            </figcaption>
          ) : null}
        </figure>
      );
    case "shot":
      return (
        <BlogShot
          base={block.base}
          alt={block.alt}
          address={block.address}
          caption={block.caption}
          width={block.width ?? 1440}
          height={block.height ?? 900}
        />
      );
    case "terminal":
      return (
        <BlogTerminal
          title={block.title}
          lines={block.lines}
          caption={block.caption}
        />
      );
    case "line":
      return (
        <BlogLineChart
          title={block.title}
          unit={block.unit}
          labels={block.labels}
          values={block.values}
          marker={block.marker}
          caption={block.caption}
        />
      );
    case "bars":
      return (
        <BlogChart
          title={block.title}
          rows={block.rows}
          caption={block.caption}
        />
      );
    case "pipeline":
      return <BlogPipeline steps={block.steps} caption={block.caption} />;
    case "loop":
      return <BlogLoopGame caption={block.caption} />;
    case "questmap":
      return <BlogQuestMap caption={block.caption} />;
    case "launch":
      return <BlogLaunch />;
    case "tenants":
      return <BlogTenantTank />;
    case "apps":
      return <BlogApps caption={block.caption} />;
    case "coldstart":
      return <BlogColdStart caption={block.caption} />;
    case "star":
      return (
        <aside className="eco-blog-star">
          <p>{block.text}</p>
          <a
            href={block.href}
            target="_blank"
            rel="noopener noreferrer"
            className="eco-blog-star-button"
            aria-label={block.label}
          >
            <IconStar size={18} aria-hidden="true" />
            <span>on GitHub</span>
          </a>
        </aside>
      );
  }
};
