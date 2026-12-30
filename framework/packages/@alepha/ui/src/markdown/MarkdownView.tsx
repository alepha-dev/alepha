import * as React from "react";

void React;

import "./MarkdownView.css";
import {
  createContext,
  lazy,
  type ReactNode,
  Suspense,
  useContext,
  useMemo,
} from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

import { SessionImage } from "../core/SessionImage.tsx";
import { DiagramErrorBoundary } from "./diagram/DiagramErrorBoundary.tsx";
import { FadeIn } from "./FadeIn.tsx";
import { MarkdownFadeContext } from "./MarkdownFadeContext.ts";
import { markdownLinkClassName } from "./markdownLinkClassName.ts";
import { FADE_PIECE, FADE_WORD, rehypeFade } from "./rehypeFade.ts";
import { rehypeHighlight } from "./rehypeHighlight.ts";
import { remarkSpoiler } from "./remarkSpoiler.ts";
import { SpoilerSpan } from "./SpoilerSpan.tsx";

/**
 * Both parsers, both layouts (`graphre` for the flowchart, arithmetic for
 * the sequence diagram) and both emitters, pulled in ONLY when a document
 * actually contains a mermaid fence.
 *
 * This is the constraint the whole diagram layer exists under: a document
 * with no diagram must pay nothing at all. One with a diagram pays one
 * chunk once, then it is cached. Measured on 2026-08-28 with both diagram
 * types in it: 64.5 kB raw, **22.2 kB gzip**, 19.4 kB brotli - against
 * 17.95 kB gzip when it drew flowcharts only. If it ever passes ~26 kB,
 * split the two pipelines into two chunks so a flowchart-only document
 * stops paying for the sequence one.
 *
 * ⚠️ A lazy import a bundler decides to inline fails silently: the feature
 * still works and the cost moves into the entry chunk. After changing this,
 * build an app that renders a `MarkdownView` (Lore does, in `lore/` in this
 * repository) and confirm, from its directory, that the
 * diagram code is in a chunk of its own and the entry has none of it:
 *
 *     yarn alepha build
 *     grep -rl 'addBorderSegments\|sequenceDiagram' dist/public/
 */
const MermaidFence = lazy(() => import("./diagram/MermaidFence.tsx"));

/*
 * Context exemption: `react-markdown` draws the elements, so nothing of the
 * view's can be passed to them. A map of components made for each render
 * would draw the whole document again from nothing.
 */
const MarkdownViewContext = createContext<
  Pick<MarkdownViewProps, "renderLink" | "renderImage" | "trailing">
>({});

export interface MarkdownViewProps {
  content: string;
  /**
   * Extra classes for the prose root, merged after the defaults so a caller
   * can set its own reading face or measure. The defaults it overrides are
   * `text-sm leading-relaxed`: a surface that sets prose in a display serif
   * needs both, and no parent wrapper can supply them, since they sit on
   * this element rather than being inherited.
   */
  className?: string;
  /**
   * Renders every link instead of the default `<a href>`: an app routes an
   * internal path through its own router link, or leaves a link it does not
   * trust as plain text (an assistant's reply may carry a path that does not
   * exist). Return `children` alone to drop the link.
   *
   * The link's look comes with it as `className`: put it on the anchor the
   * renderer draws, and a custom link reads as every other link of the
   * prose, underline and hover included.
   */
  renderLink?: MarkdownLinkRenderer;
  /**
   * Renders every image instead of the default `<img src>`: a repository's
   * README points at `logo.png` beside it, which only the app can turn into
   * a URL it serves. Return `null` to drop the image.
   */
  renderImage?: MarkdownImageRenderer;
  /**
   * Optional node appended inline at the end of the last top-level paragraph
   * (e.g. a compact `(edited)` marker on chat messages), or rendered on its own
   * compact line below when the markdown ends in a non-paragraph block such as
   * a code fence, list, or blockquote.
   */
  trailing?: ReactNode;
}

/**
 * See {@link MarkdownViewProps.renderImage}.
 */
export type MarkdownImageRenderer = (image: {
  src?: string;
  alt?: string;
  title?: string;
}) => ReactNode;

/**
 * See {@link MarkdownViewProps.renderLink}.
 */
export type MarkdownLinkRenderer = (link: {
  href?: string;
  children: ReactNode;
  /**
   * The classes the default link wears. Put them on the anchor to keep its
   * look, leave them off text that is not a link.
   */
  className: string;
}) => ReactNode;

/**
 * Renders markdown as formatted prose.
 *
 * ## Diagrams
 *
 * A ` ```mermaid ` fence containing a **`flowchart`** or a
 * **`sequenceDiagram`** is drawn as an SVG diagram instead of a code block,
 * themed from the app's own CSS variables so dark mode needs no second
 * palette. The renderer is in-house: only flowchart layout is imported
 * (`graphre`, dagre in TypeScript, ~15.5 kB gzip), and the whole thing is
 * one lazy chunk pulled in only when a document actually contains a fence,
 * so a document with no diagram pays nothing.
 *
 * The flowchart subset is `flowchart TD|TB|LR|RL|BT`; the four node shapes
 * `[rect]` `(rounded)` `{diamond}` `((circle))`, with every other mermaid
 * bracket pair consumed and mapped onto them; edges `-->` `---` `-.->`
 * `==>` `<-->` with labels in both the `-->|text|` and `-- text -->` forms;
 * chains, `&` fans, `<br/>` line breaks and nested `subgraph`.
 *
 * The sequence subset is participants and actors, the eight arrow forms,
 * notes, `autonumber`, self-messages and the `alt` / `else` / `opt` /
 * `loop` fragment boxes. Activation bars are ignored. A wide sequence
 * diagram keeps its natural size in a scroll frame rather than shrinking
 * into the prose column.
 *
 * **Everything else degrades to the code block, silently.**
 * `classDiagram`, `gantt` and mindmaps are not drawn, `style` / `classDef`
 * are ignored, and a parse failure, a refused construct or a diagram past
 * its cap renders the plain fence rather than an error. Agents write
 * invalid mermaid, and a red box in the middle of a document is worse than
 * a grey fence. See `packages/@alepha/ui/DOC.md` for the full table.
 *
 * ## Spoilers
 *
 * `||text||` renders as a covered box that reveals on click, on Enter or on
 * Space, Discord's syntax and Discord's behaviour. Inline markdown inside it
 * survives, a code span or a fence keeps its pipes literally, and an
 * unterminated `||` renders as the two characters the author typed rather
 * than swallowing the rest of the paragraph.
 *
 * ⚠️ **It is not a security feature.** The text is in the DOM from the first
 * paint, in the raw markdown, in an export, over MCP and in any search
 * snippet. It hides a plot point from a reader's eye and nothing more.
 *
 * ## Raw HTML
 *
 * No raw HTML is ever rendered as markup: react-markdown's default is to
 * escape a raw node to text, and this component deliberately mounts no
 * plugin that changes that. A narrow `rehypeSafeImg` plugin used to promote
 * a lone `<img …>` (the one thing MDXEditor emitted for a *resized* image)
 * and was deleted along with the editor that produced it, since nothing
 * writes that markup anymore.
 *
 * Do not reach for `rehype-raw` to bring the capability back: this renders
 * content authored by one user to another, so every raw tag becoming live
 * markup turns every markdown surface in every app into an injection point.
 */
export const MarkdownView = (props: MarkdownViewProps) => {
  const fade = useContext(MarkdownFadeContext);
  const trails = Boolean(props.trailing);
  // Parsed again only when it must be: a thread draws all its messages each
  // time one of them grows. What a link or an image needs of the props comes
  // by the context, so it stays current. Words fading in are drawn again.
  const drawing = fade?.isFading() ? {} : undefined;
  const document = useMemo(
    () => (
      <ReactMarkdown
        // ⚠️ `remarkSpoiler` runs AFTER `remarkGfm`, and the order is
        // load-bearing: by then a `| a | b |` row is a table with cells, so
        // the pipes are structure and the spoiler walk never sees them as
        // text. Reversed, every two-column table would be a spoiler.
        remarkPlugins={[remarkGfm, remarkSpoiler]}
        // `plainText` claims the fence BEFORE highlighting runs: hljs would
        // otherwise tokenise the diagram source, and the fallback would be a
        // soup of spans instead of the text the author wrote.
        //
        // The plugin is the markdown module's own, over lowlight with the
        // fifteen grammars in `HIGHLIGHT_LANGUAGES`: `rehype-highlight`
        // kept all 37 of lowlight's `common` set in the chunk whatever it
        // was given. A fence in any other language renders plain.
        rehypePlugins={[
          [rehypeHighlight, { detect: true, plainText: ["mermaid"] }],
          ...(fade ? [[rehypeFade, { fade }] as [typeof rehypeFade, any]] : []),
          ...(trails ? [rehypeTrailing] : []),
        ]}
        components={components}
      >
        {props.content}
      </ReactMarkdown>
    ),
    [props.content, trails, fade, drawing],
  );
  return (
    <MarkdownViewContext.Provider value={props}>
      <div
        // `data-slot`, matching every other block here, so a host page can
        // reach the prose root without a wrapper class. Lore's folio
        // document uses it to make this inherit the reading size instead
        // of the `text-sm` default below.
        data-slot="markdown-view"
        className={`max-w-none text-sm leading-relaxed ${props.className ?? ""}`}
      >
        {document}
      </div>
    </MarkdownViewContext.Provider>
  );
};

/**
 * The age `rehypeFade` puts on what fades in.
 */
const ageOf = (props: object): number | undefined =>
  (props as { "data-age"?: number })["data-age"];

const fadeIn = ({ children, ...rest }: { children?: ReactNode }) => (
  <FadeIn age={ageOf(rest)}>{children}</FadeIn>
);

/**
 * How each element is drawn. One object for every view, and what a view was
 * given is read from its context: a component made on each render is a new
 * one to React, which would draw the whole document again from nothing each
 * time it grows.
 */
const components: Components = {
  h1: ({ children }) => (
    <h1 className="mt-6 mb-3 text-2xl font-semibold tracking-tight">
      {children}
    </h1>
  ),
  h2: ({ children }) => (
    <h2 className="mt-6 mb-2 text-xl font-semibold tracking-tight">
      {children}
    </h2>
  ),
  h3: ({ children }) => (
    <h3 className="mt-4 mb-2 text-base font-semibold">{children}</h3>
  ),
  p: ({ children }) => <p className="my-3">{children}</p>,
  ul: ({ children }) => (
    <ul className="my-3 list-disc space-y-1 ps-5">{children}</ul>
  ),
  // `start` carries the number the list was written with: "2." is a
  // list that starts at 2, never redrawn from 1.
  ol: ({ node: _node, className: _className, children, ...rest }) => (
    <ol {...rest} className="my-3 list-decimal space-y-1 ps-5">
      {children}
    </ol>
  ),
  li: ({ children }) => <li className="ps-1">{children}</li>,
  a: ({ href, children }) => (
    <MarkdownViewContext.Consumer>
      {(view) =>
        view.renderLink ? (
          view.renderLink({
            href,
            children,
            className: markdownLinkClassName,
          })
        ) : (
          <a href={href} className={markdownLinkClassName}>
            {children}
          </a>
        )
      }
    </MarkdownViewContext.Consumer>
  ),
  code: ({ children, className }) => {
    const isBlock =
      className?.includes("language-") || className?.includes("hljs");
    if (isBlock) {
      return <code className={`${className} text-xs`}>{children}</code>;
    }
    return (
      <code className="bg-muted rounded px-1.5 py-0.5 font-mono text-[0.85em]">
        {children}
      </code>
    );
  },
  pre: ({ children, node, ...rest }) => {
    const block = (
      <FadeIn
        as="pre"
        age={ageOf(rest)}
        className="border-border my-4 overflow-auto rounded-md border bg-transparent p-3 text-xs"
      >
        {children}
      </FadeIn>
    );
    const source = mermaidSource(node);
    if (!source) return block;
    return (
      <DiagramErrorBoundary fallback={block}>
        {/*
                  The loading state IS the code block: the fence is already on
                  screen, and swapping it for the diagram when the chunk lands
                  costs no spinner and no second layout.
                */}
        <Suspense fallback={block}>
          <MermaidFence source={source} fallback={block} />
        </Suspense>
      </DiagramErrorBoundary>
    );
  },
  // A `<span>` is a spoiler's or a highlighted token's, and the only
  // thing that marks a spoiler is the `data-spoiler` property
  // `remarkSpoiler` puts there. `node` is react-markdown's hast node,
  // never an attribute: spread, every token carried
  // `node="[object Object]"`.
  //
  // ⚠️ The cast is not laziness: react-markdown types a span's props
  // as `HTMLAttributes<HTMLSpanElement>`, which PERMITS writing a
  // `data-*` attribute in JSX and does not declare one for reading.
  // The alternative - a custom `hName` with its own `components` key -
  // needs a cast into `components`, whose type is keyed on intrinsic
  // elements, so it buys nothing (the same note `mermaidSource`
  // already carries).
  span: ({ children, node: _node, ...rest }) => {
    const data = rest as {
      "data-spoiler"?: unknown;
      "data-trailing-slot"?: string;
    };
    if (data["data-spoiler"]) return <SpoilerSpan>{children}</SpoilerSpan>;
    if (data["data-trailing-slot"] === "inline") {
      return (
        <span className="ms-1">
          <MarkdownViewContext.Consumer>
            {(view) => view.trailing}
          </MarkdownViewContext.Consumer>
        </span>
      );
    }
    if (data["data-trailing-slot"] === "block") {
      return (
        <div data-slot="markdown-trailing-block" className="mt-1 leading-none">
          <MarkdownViewContext.Consumer>
            {(view) => view.trailing}
          </MarkdownViewContext.Consumer>
        </div>
      );
    }
    return <span {...rest}>{children}</span>;
  },
  blockquote: ({ children }) => (
    <blockquote className="border-muted-foreground/30 my-3 border-s-2 ps-4 italic">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="border-border my-6" />,
  img: ({ src, alt, title }) => (
    <MarkdownViewContext.Consumer>
      {(view) =>
        view.renderImage ? (
          view.renderImage({
            src: typeof src === "string" ? src : undefined,
            alt,
            title,
          })
        ) : (
          <SessionImage
            src={src}
            alt={alt}
            title={title}
            className="max-w-full"
          />
        )
      }
    </MarkdownViewContext.Consumer>
  ),
  // In its own scroll box: a table wider than its column scrolls on
  // its own rather than overflowing the page around it (#Q4546).
  table: ({ children, node: _node, ...rest }) => (
    <FadeIn
      as="div"
      age={ageOf(rest)}
      className="my-4 max-w-full overflow-x-auto"
    >
      <table className="border-collapse text-xs">{children}</table>
    </FadeIn>
  ),
  th: ({ children }) => (
    <th className="border-border border px-2 py-1 text-start font-medium">
      {children}
    </th>
  ),
  td: ({ children }) => (
    <td className="border-border border px-2 py-1">{children}</td>
  ),
  // Not an HTML element, so not a key `components` declares.
  ...({
    [FADE_WORD]: fadeIn,
    [FADE_PIECE]: fadeIn,
  } as Components),
};

/**
 * The text of a ` ```mermaid ` fence, or `undefined` for every other `<pre>`.
 *
 * Reads the hast node rather than the rendered children because the source
 * has to arrive at the parser exactly as the author typed it, and walking React
 * children would mean reassembling it from whatever the renderer produced.
 *
 * The alternative wiring, a remark plugin, is more code for the same result:
 * `mdast-util-to-hast` applies `data.hName` to the `<code>` element BEFORE
 * wrapping it in `<pre>`, so renaming the code node still leaves the diagram
 * inside this bordered box. Going that way needs a custom node type and a
 * cast into `components`, whose type is keyed on intrinsic elements.
 */
const mermaidSource = (node: unknown): string | undefined => {
  const pre = node as
    | {
        children?: Array<{
          type?: string;
          tagName?: string;
          properties?: { className?: unknown };
          children?: Array<{ type?: string; value?: string }>;
        }>;
      }
    | undefined;
  const code = pre?.children?.[0];
  if (code?.type !== "element" || code.tagName !== "code") return undefined;

  const className = code.properties?.className;
  const names = Array.isArray(className)
    ? className.map(String)
    : typeof className === "string"
      ? className.split(/\s+/)
      : [];
  if (!names.includes("language-mermaid")) return undefined;

  const text = code.children
    ?.filter((child) => child.type === "text")
    .map((child) => child.value ?? "")
    .join("");
  return text?.trim() ? text : undefined;
};

/**
 * Places a synthetic `<span data-trailing-slot="inline|block" />` marker at
 * the end of the HAST tree so `MarkdownView` can render `props.trailing`
 * inline inside the last top-level `<p>`, or on a compact line below a
 * non-paragraph trailing block (#Q5653).
 */
const rehypeTrailing = () => {
  return (tree: {
    children?: Array<{
      type?: string;
      tagName?: string;
      value?: string;
      properties?: Record<string, unknown>;
      children?: Array<unknown>;
    }>;
  }) => {
    const children = tree.children;
    if (!children) return;

    let lastIndex = children.length - 1;
    while (
      lastIndex >= 0 &&
      children[lastIndex]?.type === "text" &&
      !children[lastIndex]?.value?.trim()
    ) {
      lastIndex--;
    }

    const last = lastIndex >= 0 ? children[lastIndex] : undefined;
    if (last?.type === "element" && last.tagName === "p") {
      last.children = [
        ...(last.children ?? []),
        {
          type: "element",
          tagName: "span",
          properties: { "data-trailing-slot": "inline" },
          children: [],
        },
      ];
      return;
    }

    children.push({
      type: "element",
      tagName: "span",
      properties: { "data-trailing-slot": "block" },
      children: [],
    });
  };
};
