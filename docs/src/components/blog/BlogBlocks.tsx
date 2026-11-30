import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
  outlineEntry,
} from "@alepha/ui";
import {
  IconStar,
  IconChecklist,
  IconGitPullRequest,
  IconPencil,
  IconRefresh,
  IconRobot,
  IconSailboat,
  IconShieldCheck,
  IconTestPipe,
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
import {
  type BlogBlock,
  type BlogCoverId,
  type BlogPipelineIcon,
  type BlogTerminalLine,
  blogHeadingId,
} from "./blogData.ts";
import { BlogSproutFigure } from "./BlogSprout.tsx";
import { BlogChart } from "./BlogVisuals.tsx";

/**
 * A `code` span. One that names a primitive with a reference page (`$action`)
 * links to that page as the framework page's `$client` badge does, and
 * hovering it shows the page's own one-line summary.
 */
const InlineCode = (props: { code: string }) => {
  const doc = /^\$[A-Za-z]+$/.test(props.code)
    ? docs.find((it) => it.slug === `reference-primitives-${props.code}`)
    : undefined;
  if (!doc) {
    return <code className="eco-blog-inline-code">{props.code}</code>;
  }
  return (
    <HoverCard>
      <span className="seam-badge">
        <HoverCardTrigger
          delay={150}
          render={<Link href={docsHref(doc)} className="doc-link" />}
        >
          {props.code}
        </HoverCardTrigger>
      </span>
      <HoverCardContent side="top" className="eco-blog-ref-card">
        <strong>{doc.name}</strong>
        <span>{doc.description}</span>
      </HoverCardContent>
    </HoverCard>
  );
};

const LINK = /\[([^\]]+)\]\(([^)\s]+)\)/g;

/**
 * Renders a text block's `code` spans (backticks) and `[label](href)` links.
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
      if (start > at) parts.push(part.slice(at, start));
      const [, label, href] = match;
      parts.push(
        href.startsWith("/") ? (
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
    parts.push(<Fragment key={`${index}-end`}>{part.slice(at)}</Fragment>);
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
  quest: IconChecklist,
  agent: IconRobot,
  pr: IconGitPullRequest,
  verify: IconShieldCheck,
  deploy: IconSailboat,
  edit: IconPencil,
  test: IconTestPipe,
  fix: IconRefresh,
};

interface BlogPipelineProps {
  steps: Array<{ icon: BlogPipelineIcon; label: string; detail: string }>;
  caption: string;
}

/**
 * A chain of steps with a pulse running through it, each step lighting up as
 * the pulse reaches it. The timing is CSS only: every step delays the same
 * keyframes by its own position.
 */
const BlogPipeline = (props: BlogPipelineProps) => (
  <figure className="eco-blog-figure">
    <ol
      className="eco-blog-pipe"
      style={{ ["--pipe-steps" as string]: props.steps.length }}
    >
      {props.steps.map((step, index) => {
        const Icon = PIPELINE_ICONS[step.icon];
        return (
          <li
            key={step.label}
            className="eco-blog-pipe-step"
            style={{ ["--pipe-index" as string]: index }}
          >
            <span className="eco-blog-pipe-node">
              <Icon size={20} stroke={1.7} />
            </span>
            <strong>{step.label}</strong>
            <span>{step.detail}</span>
          </li>
        );
      })}
    </ol>
    <figcaption className="eco-blog-caption">{props.caption}</figcaption>
  </figure>
);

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
        <figure className="eco-blog-image">
          <img src={block.src} alt={block.alt} width={960} height={600} />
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
