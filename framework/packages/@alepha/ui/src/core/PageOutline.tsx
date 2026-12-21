import {
  type MouseEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";

import { cn } from "./utils.ts";

/**
 * Marks an element as an entry of the nearest {@link PageOutline}.
 *
 * Spread it on any element that carries an `id`: the outline lists it, links
 * `#id` to it, and highlights it while it is the section being read. The value
 * is the label; leave it empty and the outline reads the text of the first
 * descendant marked `data-outline-label` instead, which is how a section whose
 * title is a ReactNode still gets a plain-text entry.
 *
 * `level` nests the entry under the one above it, for a page whose sections
 * have subsections: 1 (the default) is flush with the rail, 2 is indented
 * once, 3 twice. A Markdown page passes its heading depth minus one, so an
 * `h2` sits at 1 and an `h3` under it at 2.
 */
export const outlineEntry = (label?: string, options?: { level?: number }) => ({
  "data-outline": label ?? "",
  ...(options?.level && options.level > 1
    ? { "data-outline-level": String(options.level) }
    : {}),
});

/**
 * Brings `target` to the top of the box that actually scrolls it, and moves
 * nothing else.
 *
 * ⚠️ Not `scrollIntoView`: that scrolls EVERY ancestor it can, `overflow:
 * hidden` ones included. An app shell is full of those (a column clipped so
 * its child scrolls instead), and once one of them had been pushed up by a few
 * pixels the page stayed cut under its own header, since nothing a reader
 * does scrolls a hidden box back.
 */
const scrollToEntry = (target: HTMLElement, behavior?: ScrollBehavior) => {
  let scroller = target.parentElement;
  while (scroller) {
    const overflow = getComputedStyle(scroller).overflowY;
    if (
      (overflow === "auto" || overflow === "scroll") &&
      scroller.scrollHeight > scroller.clientHeight
    ) {
      break;
    }
    scroller = scroller.parentElement;
  }
  const margin =
    Number.parseFloat(getComputedStyle(target).scrollMarginTop) || 0;
  const top = target.getBoundingClientRect().top - margin;
  if (scroller) {
    scroller.scrollTo?.({
      top: scroller.scrollTop + top - scroller.getBoundingClientRect().top,
      behavior,
    });
  } else {
    window.scrollTo?.({ top: window.scrollY + top, behavior });
  }
};

/**
 * One entry of a {@link PageOutline} rail: the `id` it links to, its label,
 * and its nesting level (1 to 3).
 */
export interface PageOutlineEntry {
  id: string;
  label: string;
  level?: number;
}

interface OutlineItem {
  id: string;
  label: string;
  level: number;
}

const toItem = (entry: PageOutlineEntry): OutlineItem => ({
  id: entry.id,
  label: entry.label,
  level: Math.min(3, Math.max(1, entry.level ?? 1)),
});

/** The indent of a nested entry, one step per level below the first. */
const levelIndent: Record<number, string> = {
  1: "pl-3",
  2: "pl-6",
  3: "pl-9",
};

export interface PageOutlineProps {
  /**
   * The page itself. Every descendant with an `id` and a `data-outline`
   * attribute (see {@link outlineEntry}) becomes an entry, in document order.
   */
  children: ReactNode;

  /**
   * Heading above the entries.
   *
   * @default "On this page"
   */
  title?: ReactNode;

  /**
   * Classes for the content column, which is where a page sets its measure
   * (`max-w-3xl`) and its padding.
   */
  contentClassName?: string;

  /**
   * The entries the page already knows it has, for its first render.
   *
   * The rail is otherwise read from the DOM after mount, so a server-rendered
   * page paints without it and its content narrows once it appears: a layout
   * shift on every load. A page whose sections are known up front (a Markdown
   * page, whose headings are in its HTML) passes them here, and the rail is
   * in the first paint. The DOM still has the last word once mounted.
   *
   * Read once, at mount: a later change to it is ignored, since the DOM is
   * read from then on. A page that swaps its content in place gives the
   * outline a `key` to start it again.
   */
  entries?: PageOutlineEntry[];

  className?: string;
}

/**
 * A page with an "on this page" rail floating to the right of its content.
 *
 * The rail is sticky, highlights the entry being read, and puts the entry's
 * `#id` in the address bar on click, so the link a reader copies opens the
 * page on that section. It only shows when the page has room for it: the
 * width is measured on the outline's own box (a container query, `@5xl`, i.e.
 * 64rem), not on the viewport, because a page inside an app shell with a
 * sidebar is much narrower than the screen. On a tablet or a phone the rail
 * is gone and the content takes the whole width.
 *
 * Entries are read from the DOM rather than passed in, so a section that
 * renders conditionally (a credential that does not exist yet, a block the
 * reader has no rank for) appears and disappears from the rail on its own.
 * Fewer than two entries draw no rail: a single section needs no index.
 * Since the DOM is only read once mounted, a server-rendered page passes the
 * entries it knows of as `entries`, or its rail appears after the first paint.
 *
 * ## Deep links
 *
 * The router already scrolls to `#id` after a navigation, but only once the
 * target exists, and that is too early on a page whose sections load their own
 * data: at hydration the page is a few hundred pixels tall, the scroll lands
 * short, and the content then grows underneath it. The outline keeps the
 * target at the top while the content resizes, for up to three seconds after
 * mount, and lets go at the first wheel, touch, key or pointer press, so it
 * never fights the reader.
 */
export const PageOutline = (props: PageOutlineProps) => {
  const contentRef = useRef<HTMLDivElement>(null);
  const [items, setItems] = useState<OutlineItem[]>(() =>
    (props.entries ?? []).map(toItem),
  );
  const [activeId, setActiveId] = useState<string>();
  // While a click's smooth scroll runs, the spy would walk the highlight
  // through every section in between; hold it on the clicked entry instead.
  const pinnedRef = useRef<string | null>(null);

  // Collect entries, and keep collecting as the page renders more of itself.
  useEffect(() => {
    const root = contentRef.current;
    if (!root) return;

    // The hash this page was opened on, held until it is reached for good.
    // A hash that is not valid percent-encoding (`#100%`) is kept raw.
    const rawHash = window.location.hash.slice(1);
    let pendingHash: string | null = rawHash || null;
    try {
      pendingHash = decodeURIComponent(rawHash) || null;
    } catch {}
    const deadline = performance.now() + 3000;

    const settleHash = () => {
      if (!pendingHash) return;
      if (performance.now() > deadline) {
        release();
        return;
      }
      const target = document.getElementById(pendingHash);
      if (!target?.hasAttribute("data-outline") || !root.contains(target)) {
        return;
      }
      pinnedRef.current = pendingHash;
      setActiveId(pendingHash);
      scrollToEntry(target);
    };

    const release = () => {
      if (pendingHash && pinnedRef.current === pendingHash) {
        pinnedRef.current = null;
      }
      pendingHash = null;
    };

    const collect = () => {
      const next = Array.from(
        root.querySelectorAll<HTMLElement>("[data-outline][id]"),
      ).map((el) => ({
        id: el.id,
        label:
          el.dataset.outline ||
          el.querySelector("[data-outline-label]")?.textContent?.trim() ||
          el.id,
        level: Math.min(3, Math.max(1, Number(el.dataset.outlineLevel) || 1)),
      }));
      setItems((prev) =>
        prev.length === next.length &&
        prev.every(
          (p, i) =>
            p.id === next[i].id &&
            p.label === next[i].label &&
            p.level === next[i].level,
        )
          ? prev
          : next,
      );
      settleHash();
    };

    collect();
    const observer = new MutationObserver(collect);
    observer.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
      attributeFilter: ["id", "data-outline", "data-outline-level"],
    });
    // A section above the target growing (its data arrived) pushes the target
    // down without any mutation inside the outline's own subtree.
    const resizes =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(settleHash);
    resizes?.observe(root);

    const inputs = ["wheel", "touchstart", "keydown", "pointerdown"] as const;
    for (const type of inputs) {
      window.addEventListener(type, release, { capture: true, passive: true });
    }
    const timer = setTimeout(release, 3000);

    return () => {
      observer.disconnect();
      resizes?.disconnect();
      clearTimeout(timer);
      for (const type of inputs) {
        window.removeEventListener(type, release, { capture: true });
      }
    };
  }, []);

  // Scroll spy: the active entry is the last one whose top has crossed the
  // upper third of the viewport.
  useEffect(() => {
    if (items.length === 0) return;

    const elements = items
      .map((item) => document.getElementById(item.id))
      .filter((el): el is HTMLElement => el !== null);

    const update = () => {
      if (pinnedRef.current) return;
      const line = window.innerHeight / 3;
      let current = elements[0]?.id;
      for (const el of elements) {
        if (el.getBoundingClientRect().top <= line) current = el.id;
      }
      setActiveId(current);
    };

    update();
    // Capture phase: the page may scroll inside an app shell's container,
    // not the window, and `scroll` does not bubble.
    document.addEventListener("scroll", update, {
      capture: true,
      passive: true,
    });
    window.addEventListener("resize", update, { passive: true });
    return () => {
      document.removeEventListener("scroll", update, { capture: true });
      window.removeEventListener("resize", update);
    };
  }, [items]);

  const onClick = (event: MouseEvent<HTMLAnchorElement>, id: string) => {
    const target = document.getElementById(id);
    if (!target) return;
    // A plain `#id` link would go through the router as a navigation; this is
    // only a scroll, so it stays out of history as one.
    event.preventDefault();
    history.replaceState(history.state, "", `#${id}`);
    setActiveId(id);
    pinnedRef.current = id;
    scrollToEntry(target, "smooth");

    let last = Number.NaN;
    let still = 0;
    const settle = () => {
      if (pinnedRef.current !== id) return;
      const top = target.getBoundingClientRect().top;
      still = Math.abs(top - last) < 1 ? still + 1 : 0;
      last = top;
      if (still >= 5) {
        pinnedRef.current = null;
        return;
      }
      requestAnimationFrame(settle);
    };
    requestAnimationFrame(settle);
  };

  const showRail = items.length > 1;

  return (
    <div
      data-slot="page-outline"
      className={cn("@container w-full", props.className)}
    >
      <div className="mx-auto flex w-full justify-center gap-8">
        {/* The rail comes FIRST in the document and is drawn last (`order`).
            A browser paints a long page before it has parsed all of it: a
            rail written after the content arrived after the content's first
            paint, and the content moved aside to make room for it. */}
        {showRail ? (
          <nav
            aria-label={
              typeof props.title === "string" ? props.title : "On this page"
            }
            className="order-last hidden w-48 shrink-0 @5xl:block"
          >
            <div className="sticky top-4 flex flex-col gap-2 py-4">
              <span className="text-muted-foreground text-xs">
                {props.title ?? "On this page"}
              </span>
              <ul className="border-border flex flex-col border-l">
                {items.map((item) => {
                  const active = item.id === activeId;
                  return (
                    <li key={item.id}>
                      <a
                        href={`#${item.id}`}
                        onClick={(event) => onClick(event, item.id)}
                        aria-current={active ? "location" : undefined}
                        className={cn(
                          "-ml-px block border-l py-1 text-sm transition-colors",
                          levelIndent[item.level],
                          item.level > 1 && "text-xs",
                          active
                            ? "border-primary text-foreground"
                            : "text-muted-foreground hover:text-foreground border-transparent",
                        )}
                      >
                        {item.label}
                      </a>
                    </li>
                  );
                })}
              </ul>
            </div>
          </nav>
        ) : null}
        <div
          ref={contentRef}
          className={cn("min-w-0 flex-1", props.contentClassName)}
        >
          {props.children}
        </div>
      </div>
    </div>
  );
};
