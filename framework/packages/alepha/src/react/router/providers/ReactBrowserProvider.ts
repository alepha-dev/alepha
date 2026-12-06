import {
  $atom,
  $hook,
  $inject,
  $store,
  Alepha,
  type Infer,
  SchemaValidator,
  type State,
  z,
} from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { BrowserHeadProvider } from "alepha/react/head";
import { BUILD_HEADER, buildToken } from "alepha/server";
import { LinkProvider } from "alepha/server/links";
import { createElement } from "react";

import { reactBootOptions } from "../atoms/reactBootOptions.ts";
import BootMarker from "../components/BootMarker.tsx";
import OfflineScreen from "../components/OfflineScreen.tsx";
import { isChunkUnreachable } from "../errors/chunkUnreachable.ts";
import { ReactBootHealth } from "../services/ReactBootHealth.ts";
import { ReactDeferred } from "../services/ReactDeferred.ts";
import type { RouterPushOptions } from "../services/ReactRouter.ts";
import { ReactViewTransition } from "../services/ReactViewTransition.ts";
import { ReactBrowserRouterProvider } from "./ReactBrowserRouterProvider.ts";
import type {
  PreviousLayerData,
  ReactRouterState,
} from "./ReactPageProvider.ts";
import { ReactPrefetchProvider } from "./ReactPrefetchProvider.ts";

export type { RouterPushOptions } from "../services/ReactRouter.ts";

/**
 * React browser renderer configuration atom
 */
export const reactBrowserOptions = $atom({
  name: "alepha.react.browser.options",
  schema: z.object({
    /**
     * What the router does with scroll position after a navigation.
     *
     * - `auto` (default): what a browser does. A new navigation goes to the
     *   top, or to the `#hash` target when the URL has one; back and forward
     *   restore the position that entry was left at.
     * - `top`: always jump to the top, including on back/forward. This was the
     *   only behaviour before, and it is why Back appeared to "scroll up".
     * - `manual`: the router never touches scroll.
     */
    scrollRestoration: z.enum(["auto", "top", "manual"]),
    /**
     * Intercept clicks on plain `<a href="/...">` anchors and route them
     * through the SPA router, so authors don't need `<Link>` everywhere
     * (notably for SSR/Markdown HTML rendered as raw markup).
     *
     * Skips: modifier keys, non-primary mouse buttons, `target` other than
     * `_self`, `download`, `data-no-router`, non-http(s) schemes, hash-only
     * hrefs, external origins, and clicks already `defaultPrevented`.
     */
    interceptAnchorClicks: z.boolean().default(true),
  }),
  default: {
    scrollRestoration: "auto" as const,
    interceptAnchorClicks: true,
  },
});

export type ReactBrowserRendererOptions = Infer<
  typeof reactBrowserOptions.schema
>;

declare module "alepha" {
  interface State {
    [reactBrowserOptions.key]: ReactBrowserRendererOptions;
  }
}

// ---------------------------------------------------------------------------------------------------------------------

export class ReactBrowserProvider {
  protected readonly log = $logger();
  protected readonly client = $inject(LinkProvider);
  protected readonly alepha = $inject(Alepha);
  protected readonly router = $inject(ReactBrowserRouterProvider);
  protected readonly dateTimeProvider = $inject(DateTimeProvider);
  protected readonly browserHeadProvider = $inject(BrowserHeadProvider);
  protected readonly validator = $inject(SchemaValidator);

  protected readonly options = $store(reactBrowserOptions);
  protected readonly bootOptions = $store(reactBootOptions);
  protected readonly bootHealth = $inject(ReactBootHealth);
  protected readonly viewTransition = $inject(ReactViewTransition);
  protected readonly deferred = $inject(ReactDeferred);
  protected readonly prefetcher = $inject(ReactPrefetchProvider);

  /**
   * The build this tab runs, as the server stamps it (`x-alepha-build`).
   * `undefined` in development, where nothing is compared.
   */
  protected readonly build = buildToken(this.alepha.meta);

  /**
   * Set once a response of this origin came from another build: a deploy
   * happened since this tab loaded. The next navigation then loads the new
   * build as a full page instead of rendering here, before it asks for chunks
   * the deploy removed (the version-skew handling Next.js does).
   */
  protected staleBuild = false;

  protected readonly onFetchResponse = $hook({
    on: "client:fetch:after",
    handler: ({ url, response }) => this.noteBuild(url, response.headers),
  });

  /**
   * When the tab last asked the server for its build: a tab left open across
   * a deploy asks again when it is looked at, at most once a minute.
   */
  protected lastBuildCheck = 0;

  /**
   * Compare the build that answered `url` with this tab's own.
   */
  protected noteBuild(url: string, headers: Headers): void {
    if (!this.build || this.staleBuild) {
      return;
    }
    const served = headers.get(BUILD_HEADER);
    if (!served || served === this.build) {
      return;
    }
    // Another Alepha app (an API on its own origin) has its own build.
    if (new URL(url, this.location.href).origin !== this.location.origin) {
      return;
    }
    this.staleBuild = true;
    this.log.info("A newer build is deployed, the next navigation loads it", {
      running: this.build,
      served,
    });
  }

  /**
   * Ask the server which build it runs, when the tab comes back into view:
   * the one moment a tab left open across a deploy is about to be used, and
   * may not have made a request since. `/health` answers with the header.
   */
  protected async checkBuild(): Promise<void> {
    if (!this.build || this.staleBuild) {
      return;
    }
    const now = this.dateTimeProvider.nowMillis();
    if (now - this.lastBuildCheck < 60_000) {
      return;
    }
    this.lastBuildCheck = now;
    try {
      const res = await fetch("/health", { cache: "no-store" });
      this.noteBuild(res.url, res.headers);
    } catch {
      // Offline: the next response that does arrive says it.
    }
  }

  /**
   * Scroll offset of every history entry we have visited, keyed by the id
   * stamped into `history.state`.
   *
   * A Map rather than `history.state` itself: the position has to be written
   * for the entry we are *leaving*, and by the time `popstate` fires the
   * browser has already swapped `history.state` to the entry we are arriving
   * at, so there is nowhere left to put it.
   */
  protected readonly scrollPositions = new Map<number, number>();

  /**
   * Id of the entry currently on screen.
   */
  protected historyKey = 0;

  protected nextHistoryKey = 1;

  /**
   * How the navigation being rendered was started. Read once the transition
   * ends, to decide between restoring, anchoring and going to the top.
   *
   * Kept on the provider rather than threaded through `react:transition:end`
   * because the provider both starts every navigation and owns the hook, and
   * `transitionId` already serialises them.
   */
  protected navigationKind: "push" | "replace" | "pop" = "push";

  public get rootId() {
    return "root";
  }

  protected getRootElement() {
    const root = this.document.getElementById(this.rootId);
    if (root) {
      return root;
    }

    const div = this.document.createElement("div");
    div.id = this.rootId;

    this.document.body.prepend(div);

    return div;
  }

  /**
   * Answers the URL the first screen should show, before anything renders.
   *
   * Awaited at the top of a client-rendered boot. A path it returns (`/notes/42`,
   * with query and hash) replaces the address bar's entry, so the first
   * transition renders it and the history holds it. `undefined` keeps the
   * page's own URL. A native shell's deep-link handler installs one: the
   * WebView always loads `index.html`, and the link that launched the app has
   * to land somewhere before the router reads the location.
   *
   * Never used when hydrating server HTML: the server already rendered a URL.
   */
  public initialUrlResolver?: () => Promise<string | undefined>;

  public transitioning?: {
    to: string;
    from?: string;
  };

  /**
   * Monotonic counter used to detect stale (superseded) transitions.
   *
   * Each call to `render()` captures `++this.transitionId` and any
   * subsequent `render()` invalidates older in-flight transitions.
   * This prevents a slow page from racing past a newer navigation
   * (e.g. user clicks /pageA which has a 2s loader, then clicks /pageB:
   * pageB must remain the committed page).
   */
  protected transitionId = 0;

  public get state(): ReactRouterState {
    return this.alepha.store.get("alepha.react.router.state")!;
  }

  /**
   * Accessor for Document DOM API.
   */
  public get document() {
    return window.document;
  }

  /**
   * Accessor for History DOM API.
   */
  public get history() {
    return window.history;
  }

  /**
   * Accessor for Location DOM API.
   */
  public get location() {
    return window.location;
  }

  public get base() {
    const base = import.meta.env?.BASE_URL;
    if (!base || base === "/") {
      return "";
    }

    // Vite hands the base over with a trailing slash, and every path this is
    // joined to starts with one.
    return base.replace(/\/$/, "");
  }

  public get url(): string {
    return this.stripBase(
      this.location.pathname + this.location.search + this.location.hash,
    );
  }

  /**
   * Whether there is an in-app entry to go back to.
   *
   * `history.back()` cannot answer this: it silently does nothing at the
   * start of the session, or walks out of the app entirely. `historyKey`
   * can: it is `0` for the entry the app was loaded into and increments on
   * every push, so `> 0` means "we navigated here from inside the app" and
   * `0` covers exactly the deep-link / refresh / arrived-from-outside cases
   * a caller needs a fallback destination for. A `replace` deliberately
   * keeps the current id, since it creates no place to come back to.
   *
   * Read it when the user acts, never during render: the same component
   * renders on the server, where there is no history at all.
   */
  public get canGoBack(): boolean {
    return this.historyKey > 0;
  }

  /**
   * The URL on screen, an open overlay's over the state's own.
   */
  protected get committedUrl(): string {
    const url = this.state.overlay?.url ?? this.state.url;
    return url.pathname + url.search + url.hash;
  }

  public pushState(path: string, replace?: boolean) {
    const url = this.base + path;
    // An entry an overlay sits on says so: going forward to it reopens the
    // overlay, where the same URL with no mark is a full page.
    const background = this.state?.overlay
      ? { background: this.state.url.pathname + this.state.url.search }
      : {};

    if (replace) {
      // Same entry, same id: a replace does not create a place to come back to.
      this.history.replaceState(
        { alephaKey: this.historyKey, ...background },
        "",
        url,
      );
    } else {
      this.historyKey = this.nextHistoryKey++;
      this.history.pushState(
        { alephaKey: this.historyKey, ...background },
        "",
        url,
      );
    }
  }

  /**
   * The element that actually scrolls.
   *
   * Two layouts are in play: pages that let the document scroll, and shells
   * that keep the header fixed and scroll an inner pane instead. For the
   * second kind `window.scrollTo` is a no-op, so a layout marks its pane with
   * `data-scroll-container` and the router drives that instead.
   */
  protected getScroller(): HTMLElement | Window | undefined {
    if (typeof window === "undefined") {
      return undefined;
    }
    const marked = this.document.querySelector<HTMLElement>(
      "[data-scroll-container]",
    );
    if (marked && marked.scrollHeight > marked.clientHeight) {
      return marked;
    }
    return window;
  }

  protected getScroll(): number {
    const el = this.getScroller();
    if (!el) return 0;
    return el instanceof Window ? el.scrollY : el.scrollTop;
  }

  protected setScroll(top: number): void {
    const el = this.getScroller();
    if (!el) return;
    if (el instanceof Window) {
      el.scrollTo({ top, behavior: "instant" as ScrollBehavior });
    } else {
      el.scrollTop = top;
    }
  }

  /**
   * Remember where the entry on screen is, before we leave it.
   */
  protected saveScroll(): void {
    if (typeof window === "undefined" || this.alepha.isTest()) return;
    this.scrollPositions.set(this.historyKey, this.getScroll());
  }

  /**
   * Re-render the committed route, re-running its loaders.
   *
   * Without `props`, nothing is carried over: every layer re-runs.
   *
   * With `props`, the stack is walked until the first layer that already
   * declares that key. That layer is kept with the new value patched in, and
   * every layer BELOW it is dropped from `previous` - which is what makes
   * them re-run. Layers above keep their data untouched.
   *
   * ⚠️ Only the first key of `props` is read. That is not an oversight to fix
   * blindly: the cut point is defined by the layer owning the key, so two keys
   * owned by different layers have no single answer. If several are ever
   * needed, the shape has to change, not the loop.
   *
   * A navigation in flight is never dropped: the invalidation waits for it,
   * then re-runs the loaders of the page it landed on.
   *
   * @public Reached through `ReactRouter.invalidate`, which is what
   * applications call.
   */
  public async invalidate(props?: Record<string, any>) {
    // Rendering now would take a new transition id for the URL still in the
    // address bar, and the pending push would find itself superseded.
    while (this.navigating) {
      await this.navigating;
    }

    const previous: PreviousLayerData[] = [];

    this.log.trace("Invalidating layers");

    if (props) {
      const [key] = Object.keys(props);
      const value = props[key];

      for (const layer of this.state.layers) {
        if (layer.props && key in layer.props) {
          previous.push({
            ...layer,
            props: {
              ...layer.props,
              [key]: value,
            },
          });
          break;
        }
        previous.push(layer);
      }
    }

    await this.render({ previous, overlay: !!this.state.overlay });
  }

  public async push(
    url: string,
    options: RouterPushOptions = {},
  ): Promise<void> {
    this.log.trace(`Going to ${url}`, {
      url,
      options,
    });

    // The offline screen is up, so the boot never finished: its tasks (a
    // session restore) have not run, and a plain transition would render the
    // page without them, a signed-in user's link landing on the sign-in page.
    // Boot again for this URL instead, like the screen's retry would.
    if (this.state?.name === "offline") {
      this.pushState(url, options.replace);
      await this.retryBoot();
      const landed = this.committedUrl;
      if (this.state.name !== "offline" && landed !== url) {
        this.pushState(landed, true);
      }
      return;
    }

    // A deploy happened since this tab loaded: load the new build for this
    // URL as a full page. Never settles, like any navigation that leaves the
    // document; the page on screen stays until the new one replaces it.
    if (this.staleBuild) {
      ++this.transitionId;
      const target = this.base + url;
      if (options.replace) {
        this.location.replace(target);
      } else {
        this.location.assign(target);
      }
      return new Promise<void>(() => {});
    }

    // Before anything renders: the offset belongs to the entry we are on, and
    // it is gone the moment the new view paints.
    this.saveScroll();
    this.navigationKind = options.replace ? "replace" : "push";
    this.viewTransition.browserAnimated = false;
    this.viewTransition.direction = this.navigationKind;

    const myTransitionId = ++this.transitionId;

    const navigation = this.navigate(url, options, myTransitionId);
    const settled: Promise<void> = navigation
      .catch(() => undefined)
      .finally(() => {
        if (this.navigating === settled) {
          this.navigating = undefined;
        }
      });
    this.navigating = settled;
    await navigation;
  }

  /**
   * Waits for the `popstate` event being handled to be over.
   *
   * React renders a transition scheduled inside a `popstate` event at once,
   * in a lane where it never starts a view transition, and a page that is
   * already loaded finishes its whole navigation in the microtasks of that
   * event. One task later the event is gone and going back animates like
   * going forward. Not when the browser animated the gesture itself: nothing
   * will animate then, and the swap should stay immediate.
   */
  protected async outsidePopstate(): Promise<void> {
    if (this.viewTransition.browserAnimated) {
      return;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }

  /**
   * The `push()` in flight, settled once it committed, failed or was
   * superseded. What {@link invalidate} waits for.
   */
  protected navigating?: Promise<void>;

  /**
   * The navigation half of {@link push}: render the target, then record it
   * in history unless a newer navigation took over.
   */
  protected async navigate(
    url: string,
    options: RouterPushOptions,
    myTransitionId: number,
  ): Promise<void> {
    await this.render({
      url,
      previous: options.force ? [] : this.state.layers,
      meta: options.meta,
      transitionId: myTransitionId,
      overlay: true,
      prefetched: !options.force,
    });

    // A newer navigation has superseded us: bail out without touching
    // history, otherwise we'd push a duplicate/stale entry.
    if (myTransitionId !== this.transitionId) {
      return;
    }

    // when redirecting in browser
    // The hash is part of the identity of the committed route: without it,
    // pushing "/docs#section" never matches "/docs" and takes the redirect
    // branch below, which rewrites history without the fragment.
    const committed = this.committedUrl;

    if (committed !== url) {
      // Forward `replace`: a loader redirect used to always PUSH, so history
      // grew and Back landed on an entry that immediately redirected again.
      this.pushState(committed, options?.replace);
      return;
    }

    this.pushState(url, options.replace);
  }

  protected async render(options: RouterRenderOptions = {}): Promise<void> {
    const myTransitionId = options.transitionId ?? ++this.transitionId;
    // `this.state` is undefined until the FIRST successful (non-redirect) render commits it
    // (the getter reads an atom nothing has ever `set` yet). The redirect-follow-up call below
    // (`return await this.render({ url: redirect, transitionId: myTransitionId })`) omits
    // `previous` entirely, so when the very first render's route loader throws a Redirection,
    // this.state is still unset: fall back to an empty layer stack instead of crashing when
    // reading `.layers` off `undefined`.
    // Optional-chained with a `[]` fallback, matching the same defensive read this file already
    // uses for `this.state?.url.pathname` a few lines below.
    const previous = options.previous ?? this.state?.layers ?? [];
    const url = options.url ?? this.url;
    const start = this.dateTimeProvider.now();

    this.transitioning = {
      to: url,
      from: this.state?.url.pathname,
    };

    // What a page's `viewTransition` function is told it comes from. A
    // redirect's follow-up lands here again with the same state on screen.
    this.viewTransition.from = this.state;

    this.log.debug("Transitioning...", {
      to: url,
    });

    const isStale = () => this.transitionId !== myTransitionId;

    const redirect = await this.router.transition(
      new URL(`http://localhost${url}`),
      previous,
      options.meta,
      isStale,
      { overlay: options.overlay, prefetched: options.prefetched },
    );

    // A newer navigation has superseded us between the time we awaited
    // transition() and now. Drop everything: don't follow redirects, don't
    // log success, don't clear `transitioning` (the newer render owns it).
    if (isStale()) {
      this.log.debug("Transition superseded: discarding stale result", {
        to: url,
      });
      return;
    }

    if (redirect) {
      this.log.info("Redirecting to", {
        redirect,
      });

      // if redirect is an absolute URL, use window.location.href (full page reload)
      if (redirect.startsWith("http")) {
        window.location.href = redirect;
        // The page is being left: nothing below applies, and bumping the
        // transition id makes the caller's push() treat this navigation as
        // superseded so it does not record a history entry for a page the
        // user is already on.
        this.transitionId++;
        return;
      } else {
        // if redirect is a relative URL, use render() (single page app).
        // Inherit the current transitionId: a redirect is a continuation of
        // the same navigation, not a new one. Allocating a fresh id would
        // mark the caller's `push()` stale, so it would skip `pushState()`
        // and the URL bar would never sync to the redirect target.
        return await this.render({
          url: redirect,
          transitionId: myTransitionId,
        });
      }
    }

    // A page whose code is out of reach with no network: its offline screen,
    // for this URL, rather than an error page. The bounded boot has its own.
    if (
      !this.booting &&
      this.state?.layers.some((layer) => isChunkUnreachable(layer.error))
    ) {
      this.log.warn(
        "The page's code could not be loaded offline, showing the offline screen",
      );
      this.showOffline("network", {
        url,
        retry: () => this.retryRender(url),
      });
      // The views took the error layer from the transition that just ended:
      // announce the screen that replaced it.
      await this.alepha.events.emit("react:transition:end", {
        state: this.state,
      });
    }

    const ms = this.dateTimeProvider.now().diff(start);
    this.log.info(`Transition OK [${ms}ms]`, this.transitioning);

    this.transitioning = undefined;
  }

  /**
   * Get embedded layers from the server.
   */
  protected getHydrationState(): ReactHydrationState | undefined {
    if (this.hydrationState === undefined) {
      this.hydrationState = this.readHydrationState() ?? null;
    }
    return this.hydrationState ?? undefined;
  }

  /**
   * Cached `#__ssr` payload. `null` means "read, and there was none", as
   * opposed to `undefined`, "not read yet".
   */
  protected hydrationState?: ReactHydrationState | null;

  protected readHydrationState(): ReactHydrationState | undefined {
    try {
      const el = this.document.getElementById("__ssr");
      if (el?.textContent) {
        const shared = JSON.parse(el.textContent) as ReactHydrationState;
        // The personal atoms travel apart (#E78): a page served from a cache
        // carries a private script built for this visitor, and a page with
        // none (a prerendered static file) simply has no personal state.
        return { ...shared, ...this.readPrivateState() } as ReactHydrationState;
      }
    } catch (error) {
      this.log.error("Hydration payload is not valid JSON", error);
    }
  }

  /**
   * The `#__ssr_private` payload, or nothing. Read apart from the shared one
   * so that a broken private script costs the visitor's state, never the
   * page's.
   */
  protected readPrivateState(): Record<string, unknown> | undefined {
    try {
      const el = this.document.getElementById("__ssr_private");
      if (el?.textContent) {
        return JSON.parse(el.textContent) as Record<string, unknown>;
      }
    } catch (error) {
      this.log.error("Hydration payload is not valid JSON", error);
    }
  }

  /**
   * Install the SSR payload into the store BEFORE any `start` hook runs.
   *
   * Hydration is inbound state: it is what the server already decided, so the
   * app must boot with it in place, not adopt it afterwards. Applying it in
   * `ready` (where the render happens) left every `start` hook reading a store
   * the server had already filled in: they saw defaults and configured
   * themselves against a value that was about to change.
   *
   * i18n is the case that exposed it. `I18nProvider`'s `start` hook preloads
   * the dictionaries for the active language; with the payload unapplied it
   * read `lang` as empty, fell back to `fallbackLang`, and preloaded the wrong
   * dictionary. `applyHydration` then set the real language in `ready`, but
   * `StateManager.set` emits `state:mutated` fire-and-forget, so the loader for
   * the real language was still in flight when `render()` hydrated React one
   * line later. `translate()` found the active dictionary empty, fell through
   * to the loaded fallback one, and rendered the whole page in the fallback
   * language while `lang` already said otherwise: a hydration mismatch that
   * never repaired itself, because finishing a dictionary load notifies nobody.
   *
   * Applying the payload here closes that window at the source: `start` hooks
   * see the language the server actually chose, and preload against it.
   */
  protected readonly hydrateBeforeStart = $hook({
    on: "start",
    priority: "first",
    handler: async () => {
      await this.payloadWritten();

      const hydration = this.getHydrationState();
      if (hydration) {
        this.applyHydration(hydration);
      }
    },
  });

  /**
   * Wait until `#__ssr` is in the document.
   *
   * The entry is an `async` module, so it can run while the parser is still
   * on the page. A page with a deferred value writes its payload after the
   * shell and says so with an event, which is what starts hydration before the
   * stream ends. Any other page writes it at the end of the document, and
   * `DOMContentLoaded` is that moment, as it was for a deferred script.
   *
   * Reading the element is not enough: it can exist with half its JSON.
   */
  protected async payloadWritten(): Promise<void> {
    const flag = window as unknown as { __alephaBoot?: number };
    if (this.document.readyState !== "loading" || flag.__alephaBoot) {
      return;
    }
    await new Promise<void>((resolve) => {
      this.document.addEventListener("alepha:boot", () => resolve(), {
        once: true,
      });
      this.document.addEventListener("DOMContentLoaded", () => resolve(), {
        once: true,
      });
    });
  }

  /**
   * Apply the SSR hydration payload (the `#__ssr` script tag) to the atom
   * store.
   *
   * Every key except `alepha.react.router.layers` is treated as an atom
   * value. A registered atom's value is explicitly schema-validated: an
   * invalid value is dropped (warn + keep the atom's default) instead of
   * being trusted, so a tampered payload can't smuggle bad data into a
   * validated atom. Atoms not registered yet fall through to
   * `Alepha.set()`, which lets `StateManager.register()` decode them
   * against the schema the moment they first get used.
   *
   * `alepha.react.router.layers` is deliberately skipped by this loop: it
   * carries render instructions (`part`, `name`, `config`, `props`,
   * `error`), not atom values. Those are NOT hardened here and are trusted
   * as-is from the SSR payload: a tampered payload can still influence
   * rendering through this key. Validating router layers is separate,
   * future work; this method only guarantees atom values.
   */
  protected applyHydration(hydration: ReactHydrationState): void {
    for (const [key, value] of Object.entries(hydration)) {
      if (key === "alepha.react.router.layers") {
        // Render instructions, not an atom value, see the method doc
        // above. Intentionally trusted as-is.
        continue;
      }

      const atom = this.alepha.store.getAtom(key);
      if (atom) {
        const result = this.validator.safeValidate(atom.schema, value);
        if (!result.success) {
          this.log.warn(
            `Hydrated value for atom "${key}" failed schema validation, keeping default`,
          );
          continue;
        }
        this.alepha.store.set(key as keyof State, result.data, {
          skipValidation: true,
        });
      } else {
        // Not registered yet: register() will decode it when the atom
        // first gets used.
        this.alepha.set(key as keyof State, value);
      }
    }
  }

  // -------------------------------------------------------------------------------------------------------------------

  /**
   * What should happen to the scroll offset for the navigation that just
   * finished. Split out from the hook so it can be tested without a DOM: the
   * hook itself is skipped under `isTest()`, which is exactly the branch the
   * "Back scrolls to top" bug lived in.
   */
  public resolveScrollAction(hash?: string): ScrollAction {
    const mode = this.options.scrollRestoration;

    if (mode === "manual") {
      return { type: "none" };
    }

    // `top` keeps the old behaviour for anyone who wants it, back included.
    if (mode === "top") {
      return { type: "top" };
    }

    if (this.navigationKind === "pop") {
      return {
        type: "restore",
        top: this.scrollPositions.get(this.historyKey) ?? 0,
      };
    }

    // A new entry. An anchor in the URL wins over the top, which is also what
    // makes cross-page `/docs/page#section` links land on the section.
    if (hash) {
      return { type: "hash", hash };
    }

    return { type: "top" };
  }

  /**
   * Whether the views are mounted. Before that nothing can report a commit,
   * so the first screen scrolls from `react:transition:end`.
   */
  protected viewsMounted = false;

  /**
   * Set while the bounded boot runs its first transition, which decides on
   * its own whether it ends on the offline screen.
   */
  protected booting = false;

  protected readonly onFirstTransitionEnd = $hook({
    on: "react:transition:end",
    handler: ({ state }) => {
      if (!this.viewsMounted) {
        this.applyScroll(state);
      }
    },
  });

  /**
   * After the commit, never at `react:transition:end`: views commit in a
   * transition, later than that event, and a scroll applied to the page that
   * is leaving is reported as landed and then lost.
   */
  protected readonly onTransitionCommitted = $hook({
    on: "react:transition:committed",
    handler: ({ state }) => {
      // Opening or closing an overlay leaves the page behind exactly where
      // it was.
      const closedOverlay =
        this.overlayWasOpen && state.layers.every((layer) => layer.cache);
      if (!state.overlay && !closedOverlay) {
        this.applyScroll(state);
      }
    },
  });

  protected overlayWasOpen = false;

  protected readonly onTransitionBegin = $hook({
    on: "react:transition:begin",
    handler: ({ previous }) => {
      this.overlayWasOpen = !!previous?.overlay;
    },
  });

  protected applyScroll(state: ReactRouterState): void {
    if (typeof window === "undefined" || this.alepha.isTest()) {
      return;
    }

    const action = this.resolveScrollAction(state.url.hash?.slice(1));
    this.log.trace("Scroll action", action);

    switch (action.type) {
      case "none":
        return;
      case "top":
        // Synchronous: the top is reachable at any height, so it needs no
        // wait for layout and avoids a visible jump.
        this.setScroll(0);
        return;
      case "restore":
        this.restoreScroll(action.top);
        return;
      case "hash":
        this.restoreScroll(0, action.hash);
        return;
    }
  }

  /**
   * Apply a scroll offset once the new view is tall enough to hold it.
   *
   * Setting it synchronously is too early: the layers have committed but the
   * browser has not laid the new content out, so the container is still short
   * and the offset clamps: restoring 4200px into a page that is momentarily
   * 900px tall silently lands at 0. A fixed one- or two-frame delay is no
   * better, because how long the real height takes depends on the page.
   *
   * So retry per frame until the offset sticks, giving up after
   * `maxScrollRestoreFrames` (~half a second) so a target that is genuinely
   * unreachable (the page really is shorter now) cannot spin forever.
   * A newer navigation also cancels it: that one owns the scroll position now.
   */
  protected readonly maxScrollRestoreFrames = 30;

  /**
   * Run `fn` on the next frame.
   *
   * `requestAnimationFrame` does not fire at all while the document is
   * hidden (a background tab, or a restored session) so a restore scheduled
   * that way would simply never happen and the page would be left at the top
   * when the reader came back to it. Fall back to a timer in that case.
   */
  protected get documentHidden(): boolean {
    return typeof document !== "undefined" && document.hidden;
  }

  protected scheduleTimeout(fn: () => void): void {
    setTimeout(fn, 16);
  }

  protected scheduleFrame(fn: () => void): void {
    requestAnimationFrame(fn);
  }

  protected nextFrame(fn: () => void): void {
    if (this.documentHidden) {
      this.scheduleTimeout(fn);
      return;
    }
    this.scheduleFrame(fn);
  }

  protected restoreScroll(top: number, hash?: string): void {
    const ownTransitionId = this.transitionId;
    let frames = 0;

    const step = () => {
      // Superseded: the user navigated again while we were still settling.
      if (this.transitionId !== ownTransitionId) {
        return;
      }

      if (hash) {
        const target = this.document.getElementById(hash);
        if (target) {
          target.scrollIntoView();
          return;
        }
      } else {
        this.setScroll(top);
        if (Math.abs(this.getScroll() - top) <= 1) {
          return;
        }
      }

      if (++frames < this.maxScrollRestoreFrames) {
        this.nextFrame(step);
      }
    };

    // Try straight away: when the view is already laid out (a cached page, a
    // short one) this lands in the same frame and there is no visible jump.
    step();
  }

  public readonly ready = $hook({
    on: "ready",
    handler: async () => {
      // Already applied by `hydrateBeforeStart`; this only needs the render
      // instructions, which are not atom values and are not applied to the
      // store at all.
      const hydration = this.getHydrationState();
      const previous = hydration?.["alepha.react.router.layers"] ?? [];
      this.deferred.revive(previous);

      if (!hydration && this.initialUrlResolver) {
        const initial = await this.initialUrlResolver();
        if (initial) {
          this.history.replaceState(
            this.history.state,
            "",
            this.base + initial,
          );
        }
      }

      try {
        if (this.bootOptions.offline && !hydration) {
          await this.bootWithDeadline(previous);
        } else {
          await this.bootHealth.runBootTasks();
          await this.render({ previous });
        }
        this.markBootScreen();
      } catch (error) {
        this.bootHealth.report("failed", error);
        throw error;
      }

      const element = this.router.root(this.state);

      await this.alepha.events.emit("react:browser:render:before", {
        element,
        root: this.getRootElement(),
        hydration,
        state: this.state,
      });

      // The browser would otherwise restore scroll itself on back/forward,
      // and then this router would immediately overwrite it. Own it instead.
      if (this.options.scrollRestoration !== "manual") {
        try {
          this.history.scrollRestoration = "manual";
        } catch {
          // Not supported (or blocked); the router's own restore still works.
        }
      }

      // Stamp the entry the app booted on, so returning to it can be restored
      // like any other. Under the URL the first screen committed, which is
      // not the one it was asked for when its loader redirected (a protected
      // page sending a visitor to login): the address bar must not keep
      // showing the page that refused.
      const committed = this.committedUrl;
      // A reload is a full page, so an overlay's mark does not survive it, or
      // going back and forward would reopen one over nothing.
      const { background: _, ...entry } = this.history.state ?? {};
      this.history.replaceState(
        { ...entry, alephaKey: this.historyKey },
        "",
        committed === this.url ? this.location.href : this.base + committed,
      );

      this.viewsMounted = true;

      this.lastBuildCheck = this.dateTimeProvider.nowMillis();
      this.document.addEventListener("visibilitychange", () => {
        if (this.document.visibilityState === "visible") {
          void this.checkBuild();
        }
      });

      window.addEventListener("popstate", (event) => {
        // A swipe back the browser already animated: animating it again would
        // play the page twice.
        this.viewTransition.browserAnimated =
          event.hasUAVisualTransition === true;

        // `popstate` fires while the outgoing view is still on screen, so the
        // offset now on the page belongs to the entry we are leaving. Save it
        // under the id we were on, before adopting the one we arrived at.
        this.saveScroll();
        this.navigationKind = "pop";
        const key = (this.history.state as { alephaKey?: number } | null)
          ?.alephaKey;
        const arrived = typeof key === "number" ? key : 0;
        // Ids only grow with each push, so a smaller one is an older entry.
        this.viewTransition.direction =
          arrived < this.historyKey ? "back" : "forward";
        this.historyKey = arrived;

        // Skip rendering only if the entire URL (path + search) is
        // unchanged from current state. Comparing pathname alone misses
        // back/forward between two URLs that share a path but differ
        // in query params (e.g. an in-page filter `?dir=5` → root),
        // those legitimately need a re-render. If you want to update
        // query params silently without triggering a render, use
        // history.replaceState directly; popstate by definition means
        // the user navigated.
        const onScreen = this.state.overlay?.url ?? this.state.url;
        if (
          this.base + onScreen.pathname === this.location.pathname &&
          (onScreen.search ?? "") === (this.location.search ?? "")
        ) {
          return;
        }

        // The URL is already the one wanted: reloading it loads the new build.
        if (this.staleBuild) {
          this.location.reload();
          return;
        }

        this.log.debug("Popstate event triggered - rendering new state", {
          url: this.location.pathname + this.location.search,
        });

        const entry = this.history.state as { background?: string } | null;
        // Taken now, so a push that lands before the render below starts is
        // the newer navigation, and wins.
        const transitionId = ++this.transitionId;
        this.outsidePopstate()
          .then(() =>
            this.render({ overlay: !!entry?.background, transitionId }),
          )
          .catch((e) => this.log.error(e));
      });

      this.attachAnchorInterceptor();
      this.prefetcher.attach();
    },
  });

  /**
   * Whether `path` resolves to one of the app's pages. See
   * {@link ReactBrowserRouterProvider.resolvesToPage}.
   */
  public resolvesToPage(path: string): boolean {
    return this.router.resolvesToPage(path);
  }

  /**
   * Fetch the code of the page at `url`. See {@link ReactPrefetchProvider}.
   */
  public prefetch(url: string): void {
    this.prefetcher.prefetch(url);
  }

  /**
   * The first transition, bounded: what an app whose API may be unreachable
   * boots through (see `reactBootOptions`).
   *
   * The transition races the deadline. Past it, the transition is superseded
   * (its result, whenever it arrives, is dropped like any stale navigation)
   * and the offline screen is committed instead, so `ready` completes and
   * every later `ready` hook runs. A transition that finished with a request
   * that got no response ends on the offline screen too. Any HTTP answer, an
   * error status included, is not offline and keeps its ordinary handling.
   */
  protected async bootWithDeadline(previous: PreviousLayerData[]) {
    const myTransitionId = ++this.transitionId;
    const controller = new AbortController();

    // Boot tasks (a session restore) run inside the race, so an API that
    // never answers them is bounded like a loader. One that fails for lack of
    // a response ends on the offline screen; any other failure propagates.
    this.booting = true;
    const rendering = (async () => {
      try {
        await this.bootHealth.runBootTasks();
      } catch (error) {
        if (this.bootHealth.isNetworkError(error)) {
          return "unreachable" as const;
        }
        throw error;
      }
      if (myTransitionId !== this.transitionId) {
        return "rendered" as const;
      }
      await this.render({ previous, transitionId: myTransitionId });
      return "rendered" as const;
    })();
    let outcome: "rendered" | "unreachable" | "deadline";
    try {
      outcome = await Promise.race([
        rendering,
        this.dateTimeProvider
          .wait(this.bootOptions.deadline, { signal: controller.signal })
          .then(() => "deadline" as const),
      ]);
    } finally {
      controller.abort();
      this.booting = false;
    }

    if (outcome === "deadline" && myTransitionId === this.transitionId) {
      this.log.warn(
        `First transition still pending after ${this.bootOptions.deadline}ms, showing the offline screen`,
      );
      // Superseded: a late result is now stale and is discarded, and a late
      // failure is not an unhandled rejection.
      this.transitionId++;
      rendering.catch(() => undefined);
      this.showOffline("deadline");
      return;
    }

    const unreachable =
      outcome === "unreachable" ||
      this.state?.layers.some(
        (layer) => layer.error && this.bootHealth.isNetworkError(layer.error),
      );
    if (unreachable) {
      this.log.warn("The API could not be reached, showing the offline screen");
      this.showOffline("network");
    }
  }

  /**
   * Commit the offline screen as the router state, for a URL (the current
   * one by default).
   *
   * A layer of its own, named `offline`, so nothing mistakes it for a page or
   * an error. Retry re-runs the bounded transition for the same URL, unless
   * the caller gives its own.
   */
  protected showOffline(
    reason: "network" | "deadline",
    options: { url?: string; retry?: () => Promise<void> } = {},
  ) {
    const url = new URL(`http://localhost${options.url ?? this.url}`);
    const retry = options.retry ?? (() => this.retryBoot());
    const screen = this.bootHealth.offlineScreen ?? OfflineScreen;
    const state = {
      url,
      params: {},
      query: {},
      meta: {},
      head: {},
      name: "offline",
      onError: () => null,
      layers: [
        {
          name: "offline",
          index: 0,
          path: "/",
          element: createElement(screen, {
            reason,
            retry,
          }),
        },
      ],
    } as unknown as ReactRouterState;
    this.alepha.store.set("alepha.react.router.state", state);
  }

  /**
   * Retry a page whose code was out of reach: the same URL again, from no
   * previous layer (the offline screen once more if still out of reach).
   */
  protected async retryRender(url: string) {
    await this.render({ url, previous: [] });
  }

  /**
   * Retry from the offline screen: the bounded transition again, then the
   * screen it lands on (the page, or the offline screen once more) is
   * announced to the views like any transition.
   */
  protected async retryBoot() {
    await this.bootWithDeadline([]);
    if (this.state?.name === "offline") {
      await this.alepha.events.emit("react:transition:end", {
        state: this.state,
      });
    }
  }

  /**
   * Wrap the deepest layer of the first screen in the boot marker. Its
   * effect reports `healthy` once that layer is on the screen, or `failed`
   * when the screen is an error layer. Wrapped, not paired with a sibling:
   * the layer must keep the tree position the server rendered it at, or
   * every `useId` under it misses hydration (see `BootMarker`).
   */
  protected markBootScreen() {
    const layers = this.state?.layers ?? [];
    const leaf = layers[layers.length - 1];
    if (!leaf) {
      return;
    }
    const failed = layers.some(
      (layer) => layer.error || layer.name === "error",
    );
    leaf.element = createElement(
      BootMarker,
      { outcome: failed ? "failed" : "healthy" },
      leaf.element,
    );
  }

  /**
   * Attach a delegated click listener that routes plain `<a href="/...">`
   * clicks through the SPA router. Returns a detach function (used in tests).
   *
   * Bails out on modifier keys, non-primary mouse buttons, `target`, `download`,
   * `data-no-router`, hash-only hrefs, hrefs to another origin (a scheme, a
   * protocol-relative `//host`, `mailto:`), and already-prevented events.
   * Honors the runtime `interceptAnchorClicks` flag.
   */
  protected attachAnchorInterceptor(): () => void {
    const onClick = (ev: MouseEvent) => {
      if (!this.options.interceptAnchorClicks) return;
      if (ev.defaultPrevented) return;
      if (ev.button !== 0) return;
      if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;

      const node = ev.target as Element | null;
      const a = node?.closest?.("a");
      if (!a) return;

      if (a.hasAttribute("download")) return;
      if (a.hasAttribute("data-no-router")) return;

      const target = a.getAttribute("target");
      if (target && target !== "_self") return;

      const href = a.getAttribute("href");
      if (!href) return;
      if (href.startsWith("#")) return;
      // Resolved the way the browser will follow it, never read by hand: a
      // scheme, `//host`, `/\host`, or either behind whitespace or a control
      // character all leave this origin, and so do `mailto:` and `tel:`.
      // Scheme and host rather than `origin`, which is opaque ("null") for
      // the custom scheme a WebView shell is served from.
      let url: URL;
      try {
        url = new URL(href, this.location.href);
      } catch {
        return;
      }
      if (
        url.protocol !== this.location.protocol ||
        url.host !== this.location.host
      ) {
        return;
      }

      ev.preventDefault();
      const path = url.pathname + url.search + url.hash;
      this.push(this.stripBase(path)).catch((e) => this.log.error(e));
    };

    this.document.addEventListener("click", onClick);
    return () => this.document.removeEventListener("click", onClick);
  }

  protected stripBase(path: string): string {
    if (!this.base || !path.startsWith(this.base)) {
      return path;
    }

    const rest = path.slice(this.base.length);
    if (rest === "") {
      return "/";
    }

    // `/v10/about` only shares its first characters with the base `/v1`.
    if (!/^[/?#]/.test(rest)) {
      return path;
    }

    return rest.startsWith("/") ? rest : `/${rest}`;
  }
}

// ---------------------------------------------------------------------------------------------------------------------

export type ReactHydrationState = {
  "alepha.react.router.layers"?: Array<PreviousLayerData>;
} & {
  [key: string]: any;
};

/**
 * Outcome of {@link ReactBrowserProvider.resolveScrollAction}.
 */
export type ScrollAction =
  | { type: "none" }
  | { type: "top" }
  | { type: "restore"; top: number }
  | { type: "hash"; hash: string };

export interface RouterRenderOptions {
  url?: string;
  previous?: PreviousLayerData[];
  meta?: Record<string, any>;
  /**
   * Transition id used to detect supersession by a newer navigation.
   * When omitted, render() allocates a fresh id internally.
   */
  transitionId?: number;
  /**
   * The target may open as an overlay. A push, an entry that was one, and a
   * re-render of one; never a first screen.
   */
  overlay?: boolean;
  /**
   * The target may use what a prefetch loaded. A push, never an invalidation,
   * which exists to read again.
   */
  prefetched?: boolean;
}
