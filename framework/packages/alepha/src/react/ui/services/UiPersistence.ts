import { $head } from "alepha/react/head";
import { $cookie } from "alepha/server/cookies";

import { uiAtom } from "../atoms/uiAtom.ts";

/**
 * Binds the {@link uiAtom} to an `alepha-ui` cookie + injects an inline
 * boot script into the SSR head to prevent FOUC on first paint.
 *
 * Reading flow: on app boot the cookie is parsed and pushed into the atom
 * (via the `key` option on `$cookie`). Writing flow: every time the atom
 * mutates, the cookie is rewritten, so a write through `useUiState` (or the
 * hooks built on it) persists across reloads.
 *
 * Persists for 365 days; SameSite=lax so it travels on top-level navigation
 * but not on cross-origin requests.
 */
export class UiPersistence {
  /**
   * Inline `<script>` rendered by SSR into the document `<head>`. Runs
   * synchronously before any CSS or React hydration: reads the `alepha-ui`
   * cookie, resolves `mode === "system"` via `prefers-color-scheme`, and
   * applies `class="dark"` (and optional `theme-<name>`) on `<html>`, with
   * `data-color-mode` (the unresolved preference, for three-state controls),
   * `data-sidebar` (`collapsed` or `expanded`), the variable
   * `--alepha-sidebar-width` when a resizable shell's width was kept, and
   * the vision mode: the class
   * `cvd` when the colour-blind palette is on, and `data-vision` (`cvd` or
   * `normal`) always.
   *
   * Those attributes are what lets the server render the same markup for every
   * visitor and still paint each one's preferences on the first frame: the
   * hooks never read the preferences on the server (`useUiState`), so a page
   * stays shareable by the page cache (#E78).
   *
   * This is what kills the flash-of-wrong-theme (FOUC) you'd otherwise get
   * with React-effect-based theming. Failures are swallowed silently: at
   * worst the page paints in light mode for one frame.
   */
  protected static readonly colorSchemeBoot = `(function(){try{var m=document.cookie.match(/(?:^|;\\s*)alepha-ui=([^;]+)/);var s=m?JSON.parse(decodeURIComponent(m[1])):{};var mode=s.mode||"system";var dark=mode==="dark"||(mode==="system"&&window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches);var r=document.documentElement;if(dark)r.classList.add("dark");if(s.theme&&s.theme!=="default")r.classList.add("theme-"+s.theme);r.setAttribute("data-color-mode",mode);r.setAttribute("data-sidebar",s.sidebar&&s.sidebar.collapsed?"collapsed":"expanded");if(s.sidebar&&s.sidebar.width>0)r.style.setProperty("--alepha-sidebar-width",s.sidebar.width+"px");var v=s.vision==="cvd"?"cvd":"normal";if(v==="cvd")r.classList.add("cvd");r.setAttribute("data-vision",v);}catch(e){}})();`;

  /**
   * `prefix: false` because everything except the server reads and writes this
   * cookie under its bare name: the browser `$cookie` variant (which cannot see
   * the server's `alepha.name`: the runtime `APP_NAME` is neither bundled nor
   * hydrated) and {@link UiPersistence.colorSchemeBoot},
   * whose regex is a literal `alepha-ui`. Left prefixed, the server wrote and
   * looked for `myapp.alepha-ui`, so a theme chosen in the browser was invisible
   * to SSR and to the very boot script that exists to prevent the flash.
   *
   * Sharing one theme preference between two Alepha apps in the same cookie jar
   * is the intended outcome, not a regression: see the note on the i18n `lang`
   * cookie for the same trade.
   */
  ui = $cookie({
    name: "alepha-ui",
    key: uiAtom.key,
    schema: uiAtom.schema,
    ttl: [365, "days"],
    sameSite: "lax",
    prefix: false,
  });

  head = $head({
    script: [{ content: UiPersistence.colorSchemeBoot }],
  });
}
