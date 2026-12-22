import { $hook, $inject, Alepha, SchemaValidationError, z } from "alepha";
import { type DateTime, DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
// One-directional dependency, `i18n → head`: the head module never looks at
// i18n, it just receives the language through the same `$head` extension point
// an application would use.
import { $head, BrowserHeadProvider } from "alepha/react/head";
// Locale-prefix routing is optional: the router module (one-directional
// dependency, `i18n → router`) is only consulted when it is also registered.
import { RouterLocaleProvider } from "alepha/react/router";
import { $cookie } from "alepha/server/cookies";

import type {
  RegisteredI18nService,
  ServiceDictionary,
} from "../hooks/useI18n.ts";
import type { DictionaryEntry } from "../primitives/$dictionary.ts";
import { LangDirection } from "../services/LangDirection.ts";
import { RequestLangResolver } from "../services/RequestLangResolver.ts";

export class I18nProvider<
  S extends object = RegisteredI18nService,
  K extends keyof ServiceDictionary<S> = keyof ServiceDictionary<S>,
> {
  protected log = $logger();
  protected alepha = $inject(Alepha);
  protected dateTimeProvider = $inject(DateTimeProvider);
  protected browserHead = $inject(BrowserHeadProvider);

  /**
   * `<html lang>` names the language the markup is actually written in.
   *
   * `HeadProvider` defaults it to a hardcoded `en`, which is only ever right
   * for an app that registered no dictionary at all: a French page announced
   * itself as English to every screen reader and every crawler.
   *
   * A function entry rather than a literal, because there is no single answer
   * to bake in. The language is decided per request on the server (cookie,
   * `Accept-Language`, or the locale prefix) and can change at runtime in the
   * browser, so it has to be re-read every time the head is resolved. An
   * application that sets `htmlAttributes.lang` itself still wins: its own
   * `$head` registers after this one.
   *
   * `dir` is written beside it, always, `ltr` included (#Q3350): an Arabic
   * page laid out left to right never matches Tailwind's `rtl:` variants, and
   * a switch back to a left-to-right language has to clear the attribute's
   * old value. It is derived from `lang`, so the page-cache variant on
   * `lang` already covers it. An application's own `htmlAttributes.dir`
   * wins the same way.
   */
  protected readonly htmlLang = $head(() => ({
    htmlAttributes: { lang: this.lang, dir: this.dir },
  }));

  /**
   * `prefix: false` because this cookie is written by the BROWSER (`setLang`)
   * and read by the SERVER (`onRequest`). The server namespaces cookie names
   * with `alepha.name`; the browser cannot (the server's runtime `APP_NAME`
   * is neither baked into the client bundle nor hydrated), so a prefixed
   * declaration had the browser
   * write `lang` while the server looked for `myapp.lang` and never found it.
   * Choosing a language then persisted client-side only: every full page load
   * server-rendered in the `Accept-Language` language and repainted to the
   * chosen one, a hydration mismatch on every reload.
   *
   * Dropping the namespace means two Alepha apps sharing a cookie jar (same
   * host, different ports) also share their language preference. That is the
   * trade `AtomCookiePersistence` already makes, and it is benign here: an
   * unsigned, unencrypted user preference that means the same thing in both
   * apps. The namespace still guards what it was introduced for:
   * `APP_SECRET`-encrypted cookies like the auth tokens, which are server-only
   * and stay prefixed.
   */
  protected cookie = $cookie({
    name: "lang",
    schema: z.text(),
    ttl: [1, "year"],
    prefix: false,
  });

  public readonly registry: Array<{
    target: string;
    name: string;
    lang: string;
    loader: () => Promise<Record<string, DictionaryEntry>>;
    translations: Record<string, DictionaryEntry>;

    /**
     * Whether {@link loader} has already run for this entry.
     *
     * Deliberately NOT derived from `Object.keys(translations).length`: a
     * dictionary that legitimately resolves to `{}` (an empty or
     * not-yet-populated catalog) would then read as "never loaded" forever,
     * re-invoking the loader on every single switch to that language.
     */
    loaded?: boolean;
  }> = [];

  options: {
    fallbackLang: string;
    autoDetect: boolean;
    routing: "none" | "prefix";
    routingExclude: string[];
  } = {
    fallbackLang: "en",
    /**
     * When true (the default), the UI language for a first-time visitor (one
     * with no `lang` cookie) is detected server-side from the `Accept-Language`
     * header. A manually-selected language (the cookie) always takes
     * precedence, so this never overrides an explicit user choice. Set to false
     * to always start in `fallbackLang` regardless of the browser's preferred
     * language.
     */
    autoDetect: true,
    /**
     * URL strategy for languages:
     * - `"none"` (default): language lives in a cookie; URLs are not localized.
     * - `"prefix"`: each non-default language gets a path prefix (`/fr/about`),
     *   making every language a distinct, crawlable URL for SEO. The default
     *   language (`fallbackLang`) stays unprefixed. Requires the router module.
     *   The URL becomes the source of truth for language (it wins over the
     *   cookie / `Accept-Language`), and there is no automatic redirect.
     */
    routing: "none",
    /**
     * Path prefixes that stay unprefixed under `routing: "prefix"`, matched on
     * a segment boundary (`"/admin"` covers `/admin/users`, not
     * `/administration`). Ignored when `routing` is `"none"`.
     *
     * Locale prefixes buy one crawlable URL per language. Behind a sign-in
     * there is nothing to crawl, so the prefix is pure cost: a second route to
     * register and match, a language baked into every deep link into the back
     * office, and a `/en/admin` that has to keep working forever. Listing
     * `["/admin", "/account"]` keeps those subtrees on one URL.
     *
     * Inside an excluded subtree, language behaves exactly as it does under
     * `routing: "none"` (chosen through the cookie, not the URL), because
     * there is no prefix left to carry it.
     */
    routingExclude: [],
  };

  /**
   * Lazily-resolved locale-prefix router integration. Present only when both
   * the router module is registered AND `routing: "prefix"` was configured:
   * otherwise i18n stays fully standalone.
   */
  protected localeProviderResolved = false;
  protected localeProviderRef?: RouterLocaleProvider;
  protected get localeProvider(): RouterLocaleProvider | undefined {
    if (!this.localeProviderResolved) {
      this.localeProviderResolved = true;
      if (this.alepha.has(RouterLocaleProvider)) {
        this.localeProviderRef = this.alepha.inject(RouterLocaleProvider);
      }
    }
    return this.localeProviderRef;
  }

  /**
   * One formatter per language, for the same reason as {@link pluralRules}:
   * one provider serves every request, and a single cached instance gave
   * every later request the format of the first one's language.
   */
  protected dateFormats = new Map<string, Intl.DateTimeFormat>();
  protected numberFormats = new Map<string, Intl.NumberFormat>();

  /**
   * The language `Intl` is given for a language value: the value itself when
   * `Intl` accepts it, else the fallback language, else `en`. The active
   * language can be anything `setLang` was handed, and a tag `Intl` refuses
   * (`en_US`) throws a RangeError from every formatter: `l()` never throws
   * on a language.
   */
  protected intlLangs = new Map<string, string>();

  protected get intlLang(): string {
    const lang = this.lang;
    let supported = this.intlLangs.get(lang);
    if (supported === undefined) {
      supported = "en";
      for (const candidate of [lang, this.fallbackLang]) {
        try {
          Intl.getCanonicalLocales(candidate);
          supported = candidate;
          break;
        } catch {
          // Not a language tag (a RangeError): the next candidate.
        }
      }
      this.intlLangs.set(lang, supported);
    }
    return supported;
  }

  /**
   * ⚠️ Built on first use, never at construction.
   *
   * The FIRST `Intl.DateTimeFormat` of a process loads ICU locale data and
   * costs about 8 ms; the first `Intl.NumberFormat` about 1.5 ms. Every later
   * one is ~0.02 ms, because the data is then cached by the runtime. As class
   * field initializers the two of them were 9.5 ms of a 136 ms cold boot, or
   * 19% of all service construction, paid by every request that lands on a
   * cold isolate whether or not it ever formats anything. On a long-running
   * process it is paid once and invisible; on a Worker an isolate serves a
   * handful of requests, so it was being paid again and again.
   *
   * Both answer for the active language: the request's on the server.
   */
  public get dateFormat(): { format: (value: Date) => string } {
    const lang = this.intlLang;
    let format = this.dateFormats.get(lang);
    if (!format) {
      format = new Intl.DateTimeFormat(lang);
      this.dateFormats.set(lang, format);
    }
    return format;
  }

  public get numberFormat(): { format: (value: number) => string } {
    const lang = this.intlLang;
    let format = this.numberFormats.get(lang);
    if (!format) {
      format = new Intl.NumberFormat(lang);
      this.numberFormats.set(lang, format);
    }
    return format;
  }

  /**
   * One `Intl.PluralRules` per language, built on first use.
   *
   * A Map and not a single cached instance: this provider is one instance for every request while the language is per
   * request, and the language here is the ENTRY's, not the active one, so one
   * render can need two. `null` records a language `Intl` refused, so a bad
   * tag is tried once. The keys are dictionary languages, which are the
   * developer's.
   */
  protected pluralRules = new Map<string, Intl.PluralRules | null>();

  /**
   * One `Intl.NumberFormat` per language for `{count}`, for the same reasons
   * as {@link pluralRules}.
   */
  protected countFormats = new Map<string, Intl.NumberFormat | null>();

  public get languages() {
    const languages = new Set<string>();

    for (const item of this.registry) {
      languages.add(item.lang);
    }

    return Array.from(languages);
  }

  constructor() {
    this.refreshLocale();
  }

  /**
   * Configure locale-prefix routing on the router, before the SSR routes are
   * registered (`priority: "first"` runs ahead of the router's own `configure`
   * hook). No-op unless `routing: "prefix"` and the router module is present.
   */
  protected readonly onConfigure = $hook({
    on: "configure",
    priority: "first",
    handler: () => {
      const localeProvider = this.localeProvider;
      if (this.options.routing === "prefix" && localeProvider) {
        localeProvider.configure({
          enabled: true,
          defaultLocale: this.fallbackLang,
          locales: this.languages,
          excluded: this.options.routingExclude,
        });
      }
    },
  });

  /**
   * A page that reads the language varies by it, and by nothing else (#E78):
   * the page cache keys every entry by language anyway.
   */
  protected readonly langIsVariant = $hook({
    on: "configure",
    handler: () => {
      this.alepha.store.markVariant("alepha.react.i18n.lang");
    },
  });

  /**
   * Resolves the language of every request, rendered or not: an action
   * formats and translates in it too.
   */
  protected readonly onRequest = $hook({
    on: "server:request:before",
    priority: "last",
    handler: async ({ request }) => {
      this.alepha.store.set(
        "alepha.react.i18n.lang",
        this.resolveRequestLang(
          this.cookie.get(request),
          // The whole header, not `request.language` (its first tag): the
          // list is negotiated against the declared languages.
          request.headers["accept-language"],
          this.detectUrlLocale(request.url?.pathname),
        ),
      );
    },
  });

  /**
   * Detects the language carried by the request URL when `routing: "prefix"` is
   * active. Returns the locale for any URL (the prefixed one for `/fr/...`, the
   * default for an unprefixed path), or `undefined` when prefix routing is off.
   */
  protected detectUrlLocale(pathname: string | undefined): string | undefined {
    const localeProvider = this.localeProvider;
    if (localeProvider?.enabled && pathname) {
      const { locale, pathname: canonical } = localeProvider.detect(pathname);
      // An excluded subtree has no prefix to read, and `detect` reports the
      // default locale for any unprefixed path. Returning that would make the
      // URL "say" the default language and win over the cookie, pinning
      // `/admin` to `fallbackLang` and making the language switch there look
      // dead. `undefined` hands the decision back to cookie /
      // `Accept-Language`, which is the whole point of excluding it.
      if (localeProvider.isExcluded(canonical)) {
        return undefined;
      }
      return locale || undefined;
    }
    return undefined;
  }

  /**
   * Resolves the UI language for an incoming server request: the URL prefix,
   * then the `lang` cookie, then `Accept-Language` (`headerLang`, the header's
   * value), then `fallbackLang`, and always a declared language. See
   * {@link RequestLangResolver.resolve}, which the generated Cloudflare
   * worker also runs before the app boots (#E78).
   */
  protected resolveRequestLang(
    cookieLang: string | undefined,
    headerLang: string | undefined,
    urlLocale?: string,
  ): string {
    return RequestLangResolver.resolve({
      urlLocale,
      cookieLang,
      headerLang: RequestLangResolver.fromHeader(headerLang),
      languages: this.languages,
      fallbackLang: this.fallbackLang,
      autoDetect: this.options.autoDetect,
    });
  }

  /**
   * What the generated Cloudflare worker needs to resolve a request's language
   * before the app boots: the registered languages and the options. Answers
   * `react:edge:configure:before` at build time (#E78). Prefix routing with excluded
   * paths is not reproduced there: the worker then skips its pre-boot lookup.
   */
  protected readonly onEdge = $hook({
    on: "react:edge:configure:before",
    handler: (event) => {
      const localeProvider = this.localeProvider;
      event.functions = {
        ...event.functions,
        resolveLang: RequestLangResolver.resolve.toString(),
        langFromHeader: RequestLangResolver.fromHeader.toString(),
      };
      event.lang = {
        languages: this.languages,
        fallbackLang: this.fallbackLang,
        autoDetect: !!this.options.autoDetect,
        cookie: "lang",
        prefix: localeProvider?.enabled
          ? (this.options.routingExclude?.length ?? 0) > 0
            ? "unsupported"
            : {
                locales: localeProvider.prefixedLocales,
                defaultLocale: localeProvider.defaultLocale,
              }
          : undefined,
      };
    },
  });

  protected readonly onStart = $hook({
    on: "start",
    handler: async () => {
      if (this.alepha.isBrowser()) {
        // In prefix mode the URL (hydrated into the lang state by the server)
        // is the source of truth, so the cookie must not override it.
        //
        // Unless this path is excluded from prefixing, where there is no
        // prefix to be the source of truth and the cookie is the only carrier.
        // Skipping it there made the language switch look like it half-worked:
        // the sidebar changed immediately (`applyLang` writes the state) and
        // reverted on the next reload, because boot ignored the cookie
        // `setLang` had just written.
        const localeProvider = this.localeProvider;
        const urlCarriesLang =
          localeProvider?.enabled &&
          !localeProvider.isExcluded(
            localeProvider.detect(location.pathname).pathname,
          );

        if (!urlCarriesLang) {
          // Only a declared language: the cookie is unprefixed, so another
          // app on the host may have written it, with a value of its own.
          const cookieLang = this.cookie.get();
          if (cookieLang && this.languages.includes(cookieLang)) {
            this.alepha.store.set("alepha.react.i18n.lang", cookieLang);
          }
        }

        for (const item of this.registry) {
          if (item.lang === this.lang || item.lang === this.fallbackLang) {
            this.log.trace("Loading language", {
              lang: item.lang,
              name: item.name,
              target: item.target,
            });
            item.translations = await item.loader();
            item.loaded = true;
          }
        }
        return;
      }

      for (const item of this.registry) {
        item.translations = await item.loader();
        item.loaded = true;
      }
    },
  });

  protected refreshLocale() {
    this.dateTimeProvider.setLocale(this.lang);

    // Re-apply the global head so `<html lang>` follows the switch. Nothing
    // else does: choosing a language in cookie mode does not navigate, and the
    // head is otherwise only re-rendered per navigation.
    //
    // `isStarted` because the constructor calls this too, before any `$head`
    // has registered and before there is a document worth writing to.
    if (this.alepha.isBrowser() && this.alepha.isStarted()) {
      this.browserHead.refreshGlobalHead();
    }
  }

  /**
   * Activates a language: lazily loads its dictionaries (browser), updates the
   * lang state, and refreshes the locale-bound formatters. Does NOT persist a
   * cookie or navigate: that is the caller's concern. Resolves `false` when a
   * later activation has already landed, in which case this one changes
   * nothing. Rejects when its dictionary fails to load, and then counts for
   * nothing: the language in force stays, and an earlier activation still
   * loading may land.
   */
  protected applyLang = async (lang: string): Promise<boolean> => {
    const turn = ++this.langTurn;
    if (this.alepha.isBrowser()) {
      for (const item of this.registry) {
        if (lang === item.lang && !item.loaded) {
          item.translations = await item.loader();
          item.loaded = true;
        }
      }
    }

    // A later call landed while this one's dictionary loaded: it is the
    // language asked for, and this one must not land over it. Compared with
    // what LANDED, not with what was asked: a later call whose load failed
    // took nothing from this one.
    if (turn < this.langLanded) {
      return false;
    }
    this.langLanded = turn;

    this.alepha.store.set("alepha.react.i18n.lang", lang);
    this.refreshLocale();
    return true;
  };

  /**
   * Counts the language activations, and remembers the latest one that
   * landed, so each can tell once its dictionary has loaded whether a later
   * one is already in force.
   */
  protected langTurn = 0;
  protected langLanded = 0;

  public setLang = async (lang: string) => {
    const localeProvider = this.localeProvider;
    if (localeProvider?.enabled) {
      // The URL is the source of truth: switching language means navigating to
      // the same page under the new locale prefix. Dictionaries and formatters
      // are then activated via the resulting `alepha.react.router.locale`
      // change (see the `mutate` hook). No cookie is written in prefix mode.
      const { ReactRouter } = await import("alepha/react/router");
      const router = this.alepha.inject(ReactRouter);
      const canonical = localeProvider.detect(router.pathname).pathname;
      // Excluded subtrees fall through to the cookie branch below. Navigating
      // would be a no-op here (`withPrefix` returns the path unchanged, so
      // `push` would re-enter the same URL and nothing would change language),
      // and the cookie is the only thing left that can carry the choice.
      if (!localeProvider.isExcluded(canonical)) {
        await router.push(localeProvider.withPrefix(canonical, lang));
        return;
      }
    }

    const applied = await this.applyLang(lang);
    if (applied && this.alepha.isBrowser()) {
      this.cookie.set(lang);
    }
  };

  protected readonly mutate = $hook({
    on: "state:mutated",
    handler: async ({ key, value }) => {
      // Prefix-mode navigation changed the active locale (set by the router) →
      // activate the matching language (loads dictionaries, refreshes
      // formatters, and re-renders consumers via the lang state).
      if (
        key === "alepha.react.router.locale" &&
        this.localeProvider?.enabled
      ) {
        const lang = (value as string) || this.fallbackLang;
        if (lang !== this.lang) {
          await this.applyLang(lang);
        }
        return;
      }

      if (key === "alepha.react.i18n.lang" && this.alepha.isBrowser()) {
        for (const item of this.registry) {
          if (value === item.lang && !item.loaded) {
            item.translations = await item.loader();
            item.loaded = true;
          }
        }

        this.refreshLocale();

        // No re-notify here. `EventManager.emit` awaits its handlers in
        // registration order and this provider registers during `start`, so
        // every React subscriber of the lang atom is notified *after* the
        // loader above has resolved: they already render the loaded
        // dictionary. The re-set that used to live here wrote back the same
        // lang value, which `StateManager.set` drops on its equality
        // short-circuit: it emitted nothing and was pure dead code.
        // `i18n-async-dictionary-load.browser.spec.tsx` pins the behaviour it
        // was meant to guarantee.
      }
    },
  });

  public get fallbackLang(): string {
    const configured = this.options.fallbackLang;
    const hasDict = this.registry.some((item) => item.lang === configured);
    if (hasDict) {
      return configured;
    }
    return this.registry[0]?.lang ?? configured;
  }

  public get lang(): string {
    return this.alepha.store.get("alepha.react.i18n.lang") || this.fallbackLang;
  }

  /**
   * The writing direction of the active language: `"rtl"` for Arabic,
   * Hebrew, Persian, Urdu and the other right-to-left languages of
   * {@link LangDirection}, region-qualified tags included, `"ltr"` otherwise.
   */
  public get dir(): "rtl" | "ltr" {
    return LangDirection.of(this.lang);
  }

  /**
   * Translate `key` in the active language, then in the fallback language.
   * Returns the key itself when neither has it.
   */
  public translate = (
    key: string,
    args: I18nArgs = [],
    options: I18nSelector = {},
  ): string => {
    const found = this.lookup(key);
    if (!found) {
      return key;
    }
    return this.render(found.entry, args, { ...options, lang: found.lang });
  };

  /**
   * Find `key` in the active language, then in the fallback language, and say
   * which language the entry is written in: a variant is selected with the
   * rules of that language, not of the active one (an English entry reached
   * through the fallback on a Polish page is English text).
   */
  protected lookup(
    key: string,
  ): { entry: DictionaryEntry; lang: string } | undefined {
    for (const lang of [this.lang, this.fallbackLang]) {
      for (const item of this.registry) {
        if (item.lang !== lang) {
          continue;
        }
        const entry = item.translations[key];
        // A plain object inherits `constructor` and friends: only a string or
        // a variant object is an entry, and an empty string is a missing one.
        // So is an object with no `other` (a nested catalog loaded at
        // runtime, which the type forbids and no loader checks).
        if (
          (typeof entry === "string" && entry) ||
          (typeof entry === "object" &&
            entry !== null &&
            typeof entry.other === "string")
        ) {
          return { entry, lang };
        }
      }
    }
    return undefined;
  }

  public readonly l = (
    value: I18nLocalizeType,
    options: I18nLocalizeOptions = {},
  ): string => {
    // Handle numbers
    if (typeof value === "number" && !options.date) {
      return new Intl.NumberFormat(this.intlLang, options.number).format(value);
    }

    // Handle dates
    //
    // A number that reaches this point has `options.date` set, since the
    // branch above returned otherwise, so the bare `typeof` check means the
    // same as `typeof value === "number" && options.date`. It is written bare
    // on purpose: a compound condition does not narrow, and with it TypeScript
    // kept `number` alive down to the final `return value`, typing the whole
    // function `string | number` although it only ever returned a string.
    if (
      value instanceof Date ||
      this.dateTimeProvider.isDateTime(value) ||
      (typeof value === "string" && options.date) ||
      typeof value === "number"
    ) {
      // convert to DateTime with locale applied
      let dt = this.dateTimeProvider.of(value);

      // apply timezone if specified
      if (options.timezone) {
        dt = dt.tz(options.timezone);
      }

      // format using dayjs format string
      if (typeof options.date === "string") {
        if (options.date === "fromNow") {
          return dt.locale(this.lang).fromNow();
        }
        return dt.locale(this.lang).format(options.date);
      }

      // format using Intl.DateTimeFormatOptions
      if (options.date) {
        return new Intl.DateTimeFormat(
          this.intlLang,
          options.timezone
            ? { ...options.date, timeZone: options.timezone }
            : options.date,
        ).format(dt.toDate());
      }

      // default formatting with timezone
      if (options.timezone) {
        return new Intl.DateTimeFormat(this.intlLang, {
          timeZone: options.timezone,
        }).format(dt.toDate());
      }

      // default formatting
      return new Intl.DateTimeFormat(this.intlLang).format(dt.toDate());
    }

    // handle Zod errors
    if (value instanceof SchemaValidationError) {
      return value.message;
    }

    // return string values as-is
    return value;
  };

  /**
   * Look up `key` in the registered dictionaries. The `(string & {})` arm
   * keeps autocomplete for the typed dictionary keys while allowing shared
   * library components to pass arbitrary string keys (with a `default`
   * fallback) without casting to `as never`.
   *
   * Generic over the key so a catalog written `as const` has the `{name}`
   * placeholders of the entry checked against `args`. Any other catalog types
   * its values `string`, and accepts any record.
   */
  public readonly tr = <
    Key extends keyof ServiceDictionary<S>[K] | (string & {}),
  >(
    key: Key,
    options: I18nTrOptions<I18nEntryOf<ServiceDictionary<S>[K], Key>> = {},
  ): string => {
    const args: I18nArgs = options.args || [];
    const found = this.lookup(key as string);
    if (found) {
      return this.render(found.entry, args, {
        count: options.count,
        select: options.select,
        lang: found.lang,
      });
    }
    if (options.default) {
      // The default goes through `render` too. It used to be returned raw, so
      // every `tr(key, { default: "$1 rows", args })` whose key was not in a
      // catalogue displayed the literal `$1` - and the default's whole job is
      // to be what an application without that key shows. It was the admin
      // kit's own analytics counts, among others.
      //
      // A default belongs to no dictionary, so it is read as written in the
      // fallback language: it is what shows when no catalog has the key, which
      // is where the fallback chain ends.
      return this.render(options.default, args, {
        count: options.count,
        select: options.select,
        lang: this.fallbackLang,
      });
    }
    return key as string;
  };

  /**
   * Select the variant of an entry, then substitute its placeholders: `$1`,
   * `$2`, … with positional arguments, `{name}` with the named argument of
   * that name, and `{count}` with the count formatted for the entry's
   * language. `{{` and `}}` write a literal brace.
   *
   * A variant object read with a count takes the category the entry's
   * language selects for it, or `other` when the entry lacks that category or
   * the language is one `Intl` refuses. Read with a `select`, it takes the
   * variant of that name, or `other`. Read with neither, it renders `other`.
   *
   * One regex pass, not a loop of `String.replace(string, …)`. The loop had
   * two faults: it replaced `$1` before it ever considered `$10`, so `$10`
   * matched the `$1` pass and became `args[0] + "0"`; and a string pattern
   * replaces only the FIRST occurrence, so a placeholder used twice was
   * substituted once.
   *
   * A single pass also means a substituted VALUE is never rescanned, so a
   * user-supplied string that happens to contain `$2` is inserted literally
   * instead of being treated as another placeholder: the same holds for a
   * value containing `{name}` or markup. A placeholder with no corresponding
   * argument is left as written. `{count}` is the `count` option's alone: a
   * named argument called `count` does not fill it.
   */
  protected render(
    item: DictionaryEntry,
    args: I18nArgs,
    options: I18nRenderOptions = {},
  ): string {
    const lang = options.lang ?? this.lang;
    const count = options.count;
    const text = this.selectVariant(item, lang, count, options.select);
    const positional = this.isPositional(args) ? args : [];
    const named = this.isPositional(args) ? undefined : args;
    return text.replace(
      /\{\{|\}\}|\{(\w+)\}|\$(\d+)/g,
      (match, name: string | undefined, digits: string | undefined) => {
        if (match === "{{") {
          return "{";
        }
        if (match === "}}") {
          return "}";
        }
        if (name !== undefined) {
          if (name === "count") {
            return count === undefined ? match : this.formatCount(count, lang);
          }
          return named && Object.hasOwn(named, name)
            ? String(named[name])
            : match;
        }
        const index = Number.parseInt(digits ?? "", 10) - 1;
        return index >= 0 && index < positional.length
          ? String(positional[index])
          : match;
      },
    );
  }

  protected isPositional(args: I18nArgs): args is ReadonlyArray<I18nArgValue> {
    return Array.isArray(args);
  }

  /**
   * The text of an entry: the string itself, or the variant `select` names,
   * or the one `Intl.PluralRules` selects in `lang` for `count`, falling back
   * to `other`. Own properties only: a variant object is a plain object, and
   * `select: "constructor"` must not reach its prototype.
   */
  protected selectVariant(
    item: DictionaryEntry,
    lang: string,
    count: number | undefined,
    select?: string,
  ): string {
    if (typeof item === "string") {
      return item;
    }
    const name =
      select ??
      (count === undefined
        ? undefined
        : this.pluralRulesFor(lang)?.select(count));
    if (name !== undefined && Object.hasOwn(item, name)) {
      const variant = item[name];
      if (typeof variant === "string") {
        return variant;
      }
    }
    return item.other;
  }

  protected pluralRulesFor(lang: string): Intl.PluralRules | undefined {
    if (!this.pluralRules.has(lang)) {
      let rules: Intl.PluralRules | null = null;
      try {
        rules = new Intl.PluralRules(lang);
      } catch {
        // A dictionary `lang` Intl refuses (a RangeError): `other` it is.
      }
      this.pluralRules.set(lang, rules);
    }
    return this.pluralRules.get(lang) ?? undefined;
  }

  protected formatCount(count: number, lang: string): string {
    if (!this.countFormats.has(lang)) {
      let format: Intl.NumberFormat | null = null;
      try {
        format = new Intl.NumberFormat(lang);
      } catch {
        // Same as `pluralRulesFor`: a refused tag prints the bare number.
      }
      this.countFormats.set(lang, format);
    }
    return this.countFormats.get(lang)?.format(count) ?? String(count);
  }
}

/**
 * One argument of a translation, positional or named.
 */
export type I18nArgValue = string | number;

/**
 * The arguments of a translation: positional for `$1`, `$2`, …, or named for
 * `{name}`.
 */
export type I18nArgs =
  | ReadonlyArray<I18nArgValue>
  | Readonly<Record<string, I18nArgValue>>;

/**
 * What a variant entry is chosen by: a `count`, through `Intl.PluralRules`, or
 * a `select`, by variant name. One per call: the two together are a type
 * error.
 */
export type I18nSelector =
  | {
      /**
       * The number a variant entry is selected by, through the
       * `Intl.PluralRules` of the entry's own language. Also fills `{count}`,
       * formatted with `Intl.NumberFormat` for that language.
       */
      count?: number;
      select?: never;
    }
  | {
      count?: never;
      /**
       * The name of the variant to render; `other` when the entry has no
       * variant of that name.
       */
      select?: string;
    };

/**
 * The options of `tr()`. `E` is the entry the key names, when the catalog is
 * typed precisely enough to know it (`as const`).
 */
export type I18nTrOptions<E = DictionaryEntry> = {
  /**
   * Positional substitutions for `$1`, `$2`, …, or named ones for `{name}`.
   */
  args?: ReadonlyArray<I18nArgValue> | I18nNamedArgs<E>;
  /**
   * What renders when no dictionary has the key: a string or a variant
   * object, read as written in the fallback language.
   */
  default?: DictionaryEntry;
} & I18nSelector;

/**
 * The entry `Key` names in the dictionary `D`, or any entry when the key is
 * not one of its own.
 */
export type I18nEntryOf<D, Key> = 0 extends 1 & D
  ? DictionaryEntry
  : Key extends keyof D
    ? D[Key]
    : DictionaryEntry;

/**
 * The `{name}` placeholders a literal string uses: `{count}` (the `count`
 * option's), an escaped `{{name}}` and a name with a space or a brace in it
 * are not names.
 */
export type I18nPlaceholderNames<T extends string> =
  T extends `${string}{${infer Name}}${infer Rest}`
    ?
        | (Name extends
            | "count"
            | ""
            | `{${string}`
            | `${string}${" " | "{" | "}"}${string}`
            ? never
            : Name)
        | I18nPlaceholderNames<Rest>
    : never;

/**
 * The `{name}` placeholders of an entry, across every variant.
 */
export type I18nEntryNames<E> = E extends string
  ? I18nPlaceholderNames<E>
  : E extends object
    ? {
        [V in keyof E]: E[V] extends string
          ? I18nPlaceholderNames<E[V]>
          : never;
      }[keyof E]
    : never;

/**
 * Whether every string of an entry is a literal type, which is what makes its
 * names checkable.
 */
export type I18nIsLiteralEntry<E> = E extends string
  ? string extends E
    ? false
    : true
  : E extends object
    ? string extends E[keyof E]
      ? false
      : true
    : false;

/**
 * The named arguments an entry takes: exactly its `{name}` placeholders when
 * its strings are literal types (a catalog written `as const`), any record
 * otherwise.
 */
export type I18nNamedArgs<E> = 0 extends 1 & E
  ? Readonly<Record<string, I18nArgValue>>
  : [E] extends [never]
    ? Readonly<Record<string, I18nArgValue>>
    : [I18nIsLiteralEntry<E>] extends [true]
      ? { readonly [N in I18nEntryNames<E>]: I18nArgValue }
      : Readonly<Record<string, I18nArgValue>>;

/**
 * How `render` reads an entry: what selects its variant, and the language
 * the entry is written in.
 */
export interface I18nRenderOptions {
  count?: number;
  select?: string;
  lang?: string;
}

export type I18nLocalizeType =
  | string
  | number
  | Date
  | DateTime
  | SchemaValidationError;

export interface I18nLocalizeOptions {
  /**
   * Options for number formatting (when value is a number)
   * @see https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Intl/NumberFormat/NumberFormat
   */
  number?: Intl.NumberFormatOptions;
  /**
   * Options for date formatting (when value is a Date or DateTime)
   * Can be:
   * - A dayjs format string (e.g., "LLL", "YYYY-MM-DD", "dddd, MMMM D YYYY")
   * - "fromNow" for relative time (e.g., "2 hours ago")
   * - Intl.DateTimeFormatOptions for native formatting
   * @see https://day.js.org/docs/en/display/format
   * @see https://day.js.org/docs/en/display/from-now
   */
  date?: (string & {}) | "fromNow" | Intl.DateTimeFormatOptions;
  /**
   * Timezone to display dates in (when value is a Date or DateTime)
   * Uses IANA timezone names (e.g., "America/New_York", "Europe/Paris", "Asia/Tokyo")
   * @see https://day.js.org/docs/en/timezone/timezone
   */
  timezone?: string;
}
