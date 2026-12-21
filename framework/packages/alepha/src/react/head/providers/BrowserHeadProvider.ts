import { $hook, $inject, Alepha } from "alepha";
import { TrustedTypes } from "alepha/react";

import type { Head, HeadLink, HeadMeta } from "../interfaces/Head.ts";
import type { TabBadgeOptions } from "../interfaces/TabBadge.ts";
import { HeadProvider } from "./HeadProvider.ts";

/**
 * Browser-side head provider that manages document head elements.
 *
 * Used by ReactBrowserProvider and ReactBrowserRouterProvider to update
 * document title, meta tags, and other head elements during client-side
 * navigation.
 */
export class BrowserHeadProvider {
  protected readonly alepha = $inject(Alepha);
  protected readonly headProvider = $inject(HeadProvider);

  /**
   * Marks a meta/link tag as owned by the router's head reconciliation.
   */
  protected static readonly MANAGED_ATTRIBUTE = "data-alepha-head";

  /**
   * The layers of the page on screen, kept so {@link refreshGlobalHead} can
   * fill the head again with the page's own on top.
   */
  protected layers?: Array<any>;

  /**
   * The `<body>` and `<html>` attributes the last reconciled pass set: the
   * ones a later pass may remove. An attribute set by anything else (a theme
   * script, a browser extension) is never in here.
   */
  protected managedAttributes = {
    body: new Set<string>(),
    html: new Set<string>(),
  };

  /**
   * The `class` tokens the last reconciled pass added to `<body>` and
   * `<html>`. `class` is a list several writers share (a theme script's
   * `dark`, a sidebar's state), so it is owned token by token, never whole.
   */
  protected managedClasses = {
    body: new Set<string>(),
    html: new Set<string>(),
  };

  /**
   * Marks the badged favicon `<link>`. It carries no managed attribute, so a
   * reconciled pass never removes it.
   */
  protected static readonly TAB_BADGE_ATTRIBUTE = "data-alepha-tab-badge";

  /**
   * The owner a `setTabBadge` call without one writes to.
   */
  protected static readonly DEFAULT_BADGE_OWNER = Symbol("tab-badge");

  /**
   * Every registered tab badge, by owner, in registration order. The last
   * one is shown: an owner that unmounts leaves a newer one untouched, and
   * hands the tab back to the previous one when it was the newest.
   */
  protected readonly badgeOwners = new Map<symbol, TabBadgeOptions>();

  /**
   * The page's own title, without the badge's prefix.
   */
  protected baseTitle?: string;

  /**
   * The badged title this provider last wrote, while a badge shows. A
   * `document.title` that differs from it was written by someone else, and
   * becomes the new {@link baseTitle}.
   */
  protected badgedTitle?: string;

  /**
   * The unbadged `<link rel="icon">` tags, while the badged favicon stands in
   * for them, so they can be put back when the count returns to zero.
   * `managed` says whether the tag belonged to the head's reconciliation.
   */
  protected iconSources?: Array<TabBadgeIconSource>;

  /**
   * The `href` of the icon the badged favicon was drawn from.
   */
  protected badgedIconHref?: string;

  /**
   * The `href` of the icon the latest favicon render draws from, set as the
   * render starts: before the first swap (the image is still loading) it is
   * how a head pass tells that the selected icon changed under the drawing.
   */
  protected drawingIconHref?: string;

  /**
   * Bumped by every favicon render and restore, so an image that loads
   * after a newer render (or a restore) is dropped.
   */
  protected faviconToken = 0;

  /**
   * Badged favicons already drawn, keyed by source `href` and badge.
   */
  protected readonly faviconCache = new Map<string, string>();

  /**
   * The `prefers-color-scheme` listener, while a badge shows: the OS theme
   * may switch the icon the badge is drawn over.
   */
  protected colorSchemeQuery?: MediaQueryList;

  protected readonly onColorSchemeChange = () => {
    if (this.iconSources) {
      this.renderFavicon();
    }
  };

  protected readonly onStop = $hook({
    on: "stop",
    handler: () => {
      if (!this.alepha.isBrowser()) {
        return;
      }
      this.badgeOwners.clear();
      this.applyTabBadge();
      this.faviconCache.clear();
      this.baseTitle = undefined;
    },
  });

  protected get document(): Document {
    return window.document;
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Tab badge
  // -------------------------------------------------------------------------------------------------------------------

  /**
   * Show an unread count on the tab: a `(N) ` prefix on the title and a
   * badge over the favicon (see {@link TabBadgeOptions}).
   *
   * `owner` keys the registration, so several components can each hold one;
   * the most recently registered is shown. Updating an owner keeps its place.
   * Without `owner`, a shared default one is used. `undefined`, or
   * `enabled: false`, clears the owner's badge.
   *
   * Browser only: a no-op on the server.
   */
  public setTabBadge(
    badge: number | TabBadgeOptions | undefined,
    owner: symbol = BrowserHeadProvider.DEFAULT_BADGE_OWNER,
  ): void {
    const options = typeof badge === "number" ? { count: badge } : badge;
    if (!options || options.enabled === false) {
      this.clearTabBadge(owner);
      return;
    }
    this.badgeOwners.set(owner, options);
    this.applyTabBadge();
  }

  /**
   * Remove an owner's tab badge. The previous owner's shows again, or the
   * tab returns to its unbadged title and favicon when none is left.
   */
  public clearTabBadge(
    owner: symbol = BrowserHeadProvider.DEFAULT_BADGE_OWNER,
  ): void {
    if (this.badgeOwners.delete(owner)) {
      this.applyTabBadge();
    }
  }

  /**
   * The badge on screen: the last registered owner's, when its count is
   * positive.
   */
  public getTabBadge(): TabBadgeOptions | undefined {
    let active: TabBadgeOptions | undefined;
    for (const options of this.badgeOwners.values()) {
      active = options;
    }
    return active && (active.count ?? 0) > 0 ? active : undefined;
  }

  /**
   * Write the active badge (or its absence) to the title and the favicon.
   */
  protected applyTabBadge(): void {
    if (!this.alepha.isBrowser()) {
      return;
    }
    const document = this.document;
    const badge = this.getTabBadge();

    if (!badge) {
      if (this.badgedTitle !== undefined) {
        if (
          document.title === this.badgedTitle &&
          this.baseTitle !== undefined
        ) {
          document.title = this.baseTitle;
        }
        this.badgedTitle = undefined;
      }
      this.restoreFavicon();
      return;
    }

    // Before the first badge, or after someone wrote `document.title`
    // directly, the document holds the page's own title.
    if (this.badgedTitle === undefined || document.title !== this.badgedTitle) {
      this.baseTitle = document.title;
    }
    this.writeBadgedTitle(document, badge);

    if ((badge.faviconMode ?? "dot") === "none") {
      this.restoreFavicon();
    } else {
      this.watchColorScheme();
      this.renderFavicon();
    }
  }

  protected writeBadgedTitle(document: Document, badge: TabBadgeOptions): void {
    const count = badge.count ?? 0;
    const title = this.baseTitle ?? "";
    const badged = badge.formatTitle
      ? badge.formatTitle(title, count)
      : `(${this.formatCount(count)}) ${title}`;
    document.title = badged;
    // Read back: the document strips and collapses whitespace, and the
    // comparison that tells an outside write from this one needs the value
    // the document actually holds.
    this.badgedTitle = document.title;
  }

  /**
   * The page's own title, never the badged one: a functional
   * `setHead(prev => ...)` must not prefix it twice.
   */
  protected unbadgedTitle(document: Document): string {
    return this.badgedTitle !== undefined &&
      document.title === this.badgedTitle &&
      this.baseTitle !== undefined
      ? this.baseTitle
      : document.title;
  }

  protected formatCount(count: number): string {
    return count > 99 ? "99+" : String(count);
  }

  /**
   * The unbadged icons: the ones set aside while badged, or the ones in the
   * document.
   */
  protected readIconSources(document: Document): Array<TabBadgeIconSource> {
    if (this.iconSources) {
      return this.iconSources;
    }
    return this.findIconLinks(document).map((el) => this.toIconSource(el));
  }

  protected findIconLinks(document: Document): Array<Element> {
    return [...document.head.querySelectorAll('link[rel~="icon"]')].filter(
      (el) => !el.hasAttribute(BrowserHeadProvider.TAB_BADGE_ATTRIBUTE),
    );
  }

  protected toIconSource(el: Element): TabBadgeIconSource {
    const attributes: Record<string, string> = {};
    for (const attr of el.attributes) {
      if (attr.name !== BrowserHeadProvider.MANAGED_ATTRIBUTE) {
        attributes[attr.name] = attr.value;
      }
    }
    return {
      attributes,
      managed: el.hasAttribute(BrowserHeadProvider.MANAGED_ATTRIBUTE),
    };
  }

  protected isIconLink(link: HeadLink): boolean {
    return link.rel.split(/\s+/).includes("icon");
  }

  /**
   * The icon the browser would show: the first whose `media` matches, else
   * the first without one, else the first.
   */
  protected selectIcon(
    sources: Array<TabBadgeIconSource>,
  ): TabBadgeIconSource | undefined {
    const matchMedia =
      typeof window.matchMedia === "function"
        ? (query: string) => window.matchMedia(query).matches
        : () => false;
    return (
      sources.find(
        (it) => it.attributes.media && matchMedia(it.attributes.media),
      ) ??
      sources.find((it) => !it.attributes.media) ??
      sources[0]
    );
  }

  /**
   * Draw the badge over the selected icon, then swap it in. Asynchronous:
   * the icon has to load. Any failure (no canvas, an image that does not
   * load, a cross-origin icon that taints the canvas) leaves the original
   * icons where they are.
   */
  protected renderFavicon(): void {
    const document = this.document;
    const badge = this.getTabBadge();
    if (!badge) {
      return;
    }
    const source = this.selectIcon(this.readIconSources(document));
    const href = source?.attributes.href;
    if (!source || !href) {
      return;
    }
    this.drawingIconHref = href;

    const mode = badge.faviconMode ?? "dot";
    const color = badge.color ?? "#e5484d";
    const label = mode === "count" ? this.formatCount(badge.count ?? 0) : "";
    const key = `${href}\n${mode}\n${label}\n${color}`;
    const token = ++this.faviconToken;

    const cached = this.faviconCache.get(key);
    if (cached) {
      this.swapFavicon(document, cached, href);
      return;
    }

    let canvas: HTMLCanvasElement;
    let context: CanvasRenderingContext2D | null;
    try {
      canvas = document.createElement("canvas");
      canvas.width = 64;
      canvas.height = 64;
      context = canvas.getContext("2d");
    } catch {
      return;
    }
    if (!context) {
      return;
    }

    const image = new Image();
    const crossorigin = source.attributes.crossorigin;
    if (crossorigin !== undefined) {
      image.crossOrigin =
        crossorigin === "use-credentials" ? "use-credentials" : "anonymous";
    }
    image.onload = () => {
      if (token !== this.faviconToken) {
        return;
      }
      try {
        context.clearRect(0, 0, 64, 64);
        context.drawImage(image, 0, 0, 64, 64);
        this.drawBadge(context, mode, label, color);
        const url = canvas.toDataURL("image/png");
        this.faviconCache.set(key, url);
        this.swapFavicon(document, url, href);
      } catch {
        // A tainted canvas or a missing implementation: keep the originals.
      }
    };
    image.onerror = () => {
      // The icon did not load: keep the originals.
    };
    image.src = href;
  }

  protected drawBadge(
    context: CanvasRenderingContext2D,
    mode: "dot" | "count" | "none",
    label: string,
    color: string,
  ): void {
    context.fillStyle = color;
    context.strokeStyle = "#ffffff";
    context.lineWidth = 4;
    if (mode === "count") {
      const width = Math.max(36, 14 + label.length * 16);
      const x = 64 - width;
      context.beginPath();
      context.roundRect(x, 0, width, 36, 18);
      context.fill();
      context.stroke();
      context.fillStyle = "#ffffff";
      context.font = "bold 28px sans-serif";
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillText(label, x + width / 2, 19);
      return;
    }
    context.beginPath();
    context.arc(46, 18, 16, 0, 2 * Math.PI);
    context.fill();
    context.stroke();
  }

  /**
   * Put the badged favicon in place of every unbadged `<link rel="icon">`,
   * so the browser cannot prefer an unbadged sibling (a 512 px fallback).
   */
  protected swapFavicon(document: Document, url: string, href: string): void {
    if (!this.getTabBadge()) {
      return;
    }
    const sources = this.iconSources ?? [];
    for (const el of this.findIconLinks(document)) {
      const source = this.toIconSource(el);
      if (
        !sources.some((it) => it.attributes.href === source.attributes.href)
      ) {
        sources.push(source);
      }
      el.remove();
    }
    this.iconSources = sources;

    let link = document.head.querySelector(
      `link[${BrowserHeadProvider.TAB_BADGE_ATTRIBUTE}]`,
    );
    if (!link) {
      link = document.createElement("link");
      link.setAttribute("rel", "icon");
      link.setAttribute("type", "image/png");
      link.setAttribute(BrowserHeadProvider.TAB_BADGE_ATTRIBUTE, "");
      document.head.appendChild(link);
    }
    link.setAttribute("href", url);
    this.badgedIconHref = href;
  }

  /**
   * Take the badged favicon away and put the original icons back.
   */
  protected restoreFavicon(): void {
    this.faviconToken++;
    this.unwatchColorScheme();
    const document = this.document;
    document.head
      .querySelector(`link[${BrowserHeadProvider.TAB_BADGE_ATTRIBUTE}]`)
      ?.remove();
    const sources = this.iconSources;
    this.iconSources = undefined;
    this.badgedIconHref = undefined;
    this.drawingIconHref = undefined;
    if (!sources) {
      return;
    }
    for (const source of sources) {
      const el = document.createElement("link");
      for (const [name, value] of Object.entries(source.attributes)) {
        el.setAttribute(name, value);
      }
      if (source.managed) {
        el.setAttribute(BrowserHeadProvider.MANAGED_ATTRIBUTE, "");
      }
      document.head.appendChild(el);
    }
  }

  /**
   * While the badged favicon stands in for the icons, a head pass declaring
   * icons updates the set-aside list instead of appending unbadged tags
   * beside the badge. A reconciled pass declares the whole managed set.
   */
  protected adoptIconLinks(links: Array<HeadLink>, reconcile: boolean): void {
    const sources = this.iconSources ?? [];
    const next = reconcile ? sources.filter((it) => !it.managed) : [...sources];
    for (const link of links) {
      const source = this.toIconSource(
        this.createLinkElement(this.document, link),
      );
      source.managed = reconcile || source.managed;
      const index = next.findIndex(
        (it) => it.attributes.href === source.attributes.href,
      );
      if (index === -1) {
        next.push(source);
      } else {
        next[index] = {
          ...source,
          managed: source.managed || next[index].managed,
        };
      }
    }
    this.iconSources = next;
    if (this.selectIcon(next)?.attributes.href !== this.badgedIconHref) {
      this.renderFavicon();
    }
  }

  protected watchColorScheme(): void {
    if (this.colorSchemeQuery || typeof window.matchMedia !== "function") {
      return;
    }
    this.colorSchemeQuery = window.matchMedia("(prefers-color-scheme: dark)");
    this.colorSchemeQuery.addEventListener?.(
      "change",
      this.onColorSchemeChange,
    );
  }

  protected unwatchColorScheme(): void {
    this.colorSchemeQuery?.removeEventListener?.(
      "change",
      this.onColorSchemeChange,
    );
    this.colorSchemeQuery = undefined;
  }

  // -------------------------------------------------------------------------------------------------------------------

  /**
   * Fill head state from route configurations and render to document.
   * Combines fillHead from HeadProvider with renderHead to the DOM.
   *
   * Only runs in browser environment - no-op on server.
   */
  public fillAndRenderHead(state: { head: Head; layers: Array<any> }): void {
    // Skip on server-side
    if (!this.alepha.isBrowser()) {
      return;
    }

    this.layers = state.layers;
    this.headProvider.fillHead(state);
    if (state.head) {
      // `reconcile`: a navigation replaces the page's head wholesale, so tags
      // the previous page declared and this one does not must go. Hydration
      // goes through here too, which is how server-rendered tags become
      // managed in the first place.
      this.renderHead(this.document, state.head, { reconcile: true });
    }
  }

  /**
   * Re-evaluate all global $head entries and apply the result to the DOM.
   *
   * Call this when something that affects global $head output changes at runtime
   * (e.g., theme switch). The head of the page on screen stays on top: the
   * head is filled again from the global entries and that page's layers, as a
   * navigation to the same page would. Before any page has rendered, the
   * global head is applied alone.
   */
  public refreshGlobalHead(): void {
    if (!this.layers) {
      this.renderHead(this.document, this.headProvider.resolveGlobal());
      return;
    }

    const state = { head: {} as Head, layers: this.layers };
    this.headProvider.fillHead(state);
    this.renderHead(this.document, state.head, { reconcile: true });
  }

  public getHead(document: Document): Head {
    const readTitle = () => this.unbadgedTitle(document);
    return {
      get title() {
        return readTitle();
      },
      get htmlAttributes() {
        const attrs: Record<string, string> = {};
        for (const attr of document.documentElement.attributes) {
          attrs[attr.name] = attr.value;
        }
        return attrs;
      },
      get bodyAttributes() {
        const attrs: Record<string, string> = {};
        for (const attr of document.body.attributes) {
          attrs[attr.name] = attr.value;
        }
        return attrs;
      },
      get meta() {
        const metas: HeadMeta[] = [];
        // `media` is added only when the tag carries one: a plain tag reads
        // back as `{ name, content }`, never `{ name, content, media:
        // undefined }`. The two are not the same to `toContainEqual`, nor to
        // anything else comparing these by value.
        // Get meta tags with name attribute
        for (const meta of document.head.querySelectorAll("meta[name]")) {
          const name = meta.getAttribute("name");
          const content = meta.getAttribute("content");
          const media = meta.getAttribute("media");
          if (name && content) {
            metas.push(media ? { name, content, media } : { name, content });
          }
        }
        // Get meta tags with property attribute (OpenGraph)
        for (const meta of document.head.querySelectorAll("meta[property]")) {
          const property = meta.getAttribute("property");
          const content = meta.getAttribute("content");
          const media = meta.getAttribute("media");
          if (property && content) {
            metas.push(
              media ? { property, content, media } : { property, content },
            );
          }
        }
        return metas;
      },
    };
  }

  public renderHead(
    document: Document,
    head: Head,
    options?: RenderHeadOptions,
  ): void {
    // Every meta/link this pass renders, created or updated in place. In
    // reconcile mode it becomes the new set of managed tags; anything
    // previously managed and absent from it is stale and gets removed.
    const rendered = options?.reconcile ? new Set<Element>() : undefined;

    if (head.title) {
      this.baseTitle = head.title;
      const badge = this.getTabBadge();
      if (badge && this.alepha.isBrowser()) {
        this.writeBadgedTitle(document, badge);
      } else {
        document.title = head.title;
      }
    }

    this.renderAttributes(
      document.body,
      head.bodyAttributes,
      options?.reconcile ? "body" : undefined,
    );
    this.renderAttributes(
      document.documentElement,
      head.htmlAttributes,
      options?.reconcile ? "html" : undefined,
    );

    if (head.meta) {
      // A key may come several times (`og:image`, `article:tag`): the nth
      // tag of a key in the head is the nth element of that key.
      const seen = new Map<string, number>();
      for (const it of head.meta) {
        const key = `${it.property ? "p" : "n"}\n${it.property ?? it.name}\n${it.media ?? ""}`;
        const index = seen.get(key) ?? 0;
        seen.set(key, index + 1);
        const el = this.renderMetaTag(document, it, index);
        if (el) {
          rendered?.add(el);
        }
      }
    }

    // While the badged favicon stands in for the icons, icon links update
    // the set-aside list rather than land beside the badge.
    const swapped = this.iconSources !== undefined;
    if (swapped && (head.link || options?.reconcile)) {
      this.adoptIconLinks(
        (head.link ?? []).filter((it) => this.isIconLink(it)),
        options?.reconcile === true,
      );
    }

    if (head.link) {
      for (const it of head.link) {
        if (swapped && this.isIconLink(it)) {
          continue;
        }
        // Render FIRST, then record. `rendered?.add(this.renderLinkTag(…))`
        // reads as equivalent and is not: optional chaining short-circuits
        // the whole chain, arguments included, so outside reconcile mode -
        // `useHead({ link })` and `refreshGlobalHead()`, i.e. every
        // canonical, preload, hreflang and theme-aware favicon set from the
        // client - the tag was never built at all.
        const el = this.renderLinkTag(document, it);
        rendered?.add(el);
      }
    }

    if (head.script) {
      for (const it of head.script) {
        this.renderScriptTag(document, it);
      }
    }

    if (rendered) {
      this.reconcile(document, rendered);
    }

    if (!swapped) {
      this.redrawPendingFavicon(document);
    }
  }

  /**
   * Before the badged favicon is first swapped in (its icon still loading,
   * or no icon to draw from yet), a head pass that changes the icons would
   * otherwise leave the badge drawn from the previous page's icon, or never
   * drawn: start the drawing again from the icon now selected.
   */
  protected redrawPendingFavicon(document: Document): void {
    if (!this.alepha.isBrowser()) {
      return;
    }
    const badge = this.getTabBadge();
    if (!badge || (badge.faviconMode ?? "dot") === "none") {
      return;
    }
    const href = this.selectIcon(this.readIconSources(document))?.attributes
      .href;
    if (href && href !== this.drawingIconHref) {
      this.renderFavicon();
    }
  }

  /**
   * Write `attributes` on `<body>` or `<html>`. With `owner` (a reconciled
   * pass), an attribute the previous pass set and this one does not is
   * removed: a page's `bodyAttributes` must not follow the reader to the next
   * page, where a hard load would not have them. `class` is reconciled token
   * by token, so a class another script put there stays.
   */
  protected renderAttributes(
    el: Element,
    attributes: Record<string, string> | undefined,
    owner: "body" | "html" | undefined,
  ): void {
    const set = new Set<string>();
    for (const [key, value] of Object.entries(attributes ?? {})) {
      if (owner && key === "class") {
        continue;
      }
      if (value) {
        el.setAttribute(key, value);
        set.add(key);
      } else {
        el.removeAttribute(key);
      }
    }

    if (!owner) {
      return;
    }

    const managed = this.managedAttributes[owner];
    for (const key of managed) {
      if (!set.has(key)) {
        el.removeAttribute(key);
      }
    }
    managed.clear();
    for (const key of set) {
      managed.add(key);
    }

    const classes = this.managedClasses[owner];
    const tokens = (attributes?.class ?? "").split(/\s+/).filter(Boolean);
    for (const token of classes) {
      if (!tokens.includes(token)) {
        el.classList.remove(token);
      }
    }
    classes.clear();
    for (const token of tokens) {
      el.classList.add(token);
      classes.add(token);
    }
    if (el.classList.length === 0) {
      el.removeAttribute("class");
    }
  }

  /**
   * Remove every previously-managed meta/link that this pass did not render,
   * and mark the ones it did.
   *
   * Scripts are deliberately out of scope: they have side effects, may have
   * already executed, and re-adding one on a later navigation is not
   * equivalent to leaving it in place.
   */
  protected reconcile(document: Document, rendered: Set<Element>): void {
    for (const el of document.head.querySelectorAll(
      `[${BrowserHeadProvider.MANAGED_ATTRIBUTE}]`,
    )) {
      if (!rendered.has(el)) {
        el.remove();
      }
    }

    for (const el of rendered) {
      el.setAttribute(BrowserHeadProvider.MANAGED_ATTRIBUTE, "");
    }
  }

  protected renderLinkTag(document: Document, link: HeadLink): Element {
    const { rel, href } = link;
    const existing = document.querySelector(
      `link[rel=${this.quote(rel)}][href=${this.quote(href)}]`,
    );
    if (existing) {
      return existing;
    }

    const el = this.createLinkElement(document, link);
    document.head.appendChild(el);
    return el;
  }

  /**
   * A detached `<link>` carrying `link`'s attributes.
   */
  protected createLinkElement(document: Document, link: HeadLink): Element {
    const { rel, href } = link;
    const el = document.createElement("link");
    el.setAttribute("rel", rel);
    el.setAttribute("href", href);
    if (link.type) {
      el.setAttribute("type", link.type);
    }
    if (link.as) {
      el.setAttribute("as", link.as);
    }
    if (link.crossorigin != null) {
      el.setAttribute(
        "crossorigin",
        link.crossorigin === true ? "" : link.crossorigin,
      );
    }
    if (link.media) {
      el.setAttribute("media", link.media);
    }
    if (link.sizes) {
      el.setAttribute("sizes", link.sizes);
    }
    if (link.hreflang) {
      el.setAttribute("hreflang", link.hreflang);
    }
    if (link.integrity) {
      el.setAttribute("integrity", link.integrity);
    }
    return el;
  }

  protected renderScriptTag(
    document: Document,
    script:
      | string
      | (Record<string, string | boolean | undefined> & { content?: string }),
  ): void {
    // Plain string → inline script. Dedupe by exact content match against
    // any existing inline script (handles SSR-emitted globals that would
    // otherwise be re-appended on hydration).
    if (typeof script === "string") {
      if (this.findInlineScriptByContent(document, script)) return;
      const el = document.createElement("script");
      this.applyNonce(document, el);
      el.textContent = TrustedTypes.script(script);
      document.head.appendChild(el);
      return;
    }

    const { content, ...attrs } = script;

    // src-based scripts: dedupe by src attribute (existing behaviour).
    if (attrs.src) {
      if (
        document.querySelector(`script[src=${this.quote(String(attrs.src))}]`)
      ) {
        return;
      }
    } else if (typeof attrs.id === "string") {
      // id-based dedupe: single source of truth per id.
      if (document.querySelector(`script#${CSS.escape(attrs.id)}`)) return;
    } else if (content) {
      // Inline scripts with `content` and no src/id: fall back to content match.
      if (this.findInlineScriptByContent(document, content)) return;
    }

    const el = document.createElement("script");
    for (const [key, value] of Object.entries(attrs)) {
      if (value === true) {
        el.setAttribute(key, "");
      } else if (value !== undefined && value !== false) {
        // A script's `src` is a Trusted Types sink.
        el.setAttribute(
          key,
          key === "src" ? TrustedTypes.scriptURL(String(value)) : String(value),
        );
      }
    }
    if (content) {
      this.applyNonce(document, el);
      el.textContent = TrustedTypes.script(content);
    }
    document.head.appendChild(el);
  }

  /**
   * Give an inline script the document's CSP nonce, when the server sent
   * one: a head script a client navigation inserts is checked against the
   * policy of the document, and only that nonce (or its hash) allows it.
   *
   * The server writes the nonce on `#__ssr_private` of every rendered page.
   * A browser hides the attribute's value once parsed, so it is read from the
   * `nonce` property. A page answered from the page cache has none, and
   * there only the hashed scripts run.
   */
  protected applyNonce(document: Document, el: HTMLScriptElement): void {
    const nonce = (
      document.querySelector("script[nonce]") as HTMLScriptElement | null
    )?.nonce;
    if (nonce) {
      el.nonce = nonce;
    }
  }

  /**
   * Find an existing inline `<script>` tag (no `src`) with matching textContent.
   * Used to make `renderScriptTag` idempotent across hydration + navigation,
   * so SSR-emitted global scripts aren't re-appended client-side.
   */
  protected findInlineScriptByContent(
    document: Document,
    content: string,
  ): Element | null {
    for (const existing of document.head.querySelectorAll(
      "script:not([src])",
    )) {
      if (existing.textContent === content) return existing;
    }
    return null;
  }

  /**
   * An attribute value as a quoted CSS string, for a selector. A value is
   * free text (a data URI `href`, a media query), and written raw a quote or
   * a backslash in it made the selector invalid: `querySelector` threw, on
   * hydration and on every navigation.
   */
  protected quote(value: string): string {
    return `"${CSS.escape(value)}"`;
  }

  protected renderMetaTag(
    document: Document,
    meta: HeadMeta,
    index = 0,
  ): Element | undefined {
    const { content } = meta;

    const key = meta.property
      ? `property=${this.quote(meta.property)}`
      : meta.name
        ? `name=${this.quote(meta.name)}`
        : undefined;

    if (!key) {
      return undefined;
    }

    // The identity of a meta tag is its name/property AND its media query, not
    // the name alone. Two `theme-color` tags differing only by
    // `prefers-color-scheme` are two tags, and matching on the name would make
    // the second overwrite the first, leaving one tag whose media query no
    // longer matches the colour it carries.
    //
    // `:not([media])` on the unqualified side is the other half of that: a
    // plain tag must not adopt a media-qualified one it happens to find first.
    const existing = document.querySelectorAll(
      meta.media
        ? `meta[${key}][media=${this.quote(meta.media)}]`
        : `meta[${key}]:not([media])`,
    )[index];

    if (existing) {
      existing.setAttribute("content", content);
      return existing;
    }

    const newMeta = document.createElement("meta");
    if (meta.property) {
      newMeta.setAttribute("property", meta.property);
    } else if (meta.name) {
      newMeta.setAttribute("name", meta.name);
    }
    newMeta.setAttribute("content", content);
    if (meta.media) {
      newMeta.setAttribute("media", meta.media);
    }
    document.head.appendChild(newMeta);
    return newMeta;
  }
}

/**
 * An unbadged `<link rel="icon">` set aside while the badged favicon shows.
 */
export interface TabBadgeIconSource {
  attributes: Record<string, string>;
  managed: boolean;
}

export interface RenderHeadOptions {
  /**
   * Treat `head` as the complete set of page-owned meta/link tags: mark what
   * it renders as managed and remove any tag managed by an earlier pass that
   * it does not re-declare.
   *
   * On (navigation), the DOM ends up matching what a hard load of the same URL
   * would produce, `<body>` and `<html>` attributes included. Off (the
   * default, used by `useHead`), the call only adds and updates: a partial
   * head must never be read as "everything else is stale".
   */
  reconcile?: boolean;
}
