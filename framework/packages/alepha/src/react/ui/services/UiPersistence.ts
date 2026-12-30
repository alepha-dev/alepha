import { $inject, Alepha } from "alepha";
import { $head, type Head } from "alepha/react/head";
import { $cookie } from "alepha/server/cookies";

import { uiAtom } from "../atoms/uiAtom.ts";
import { uiThemeListAtom } from "../atoms/uiThemeListAtom.ts";
import { UiThemeStorage } from "./UiThemeStorage.ts";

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
  protected readonly alepha = $inject(Alepha);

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
   * `normal`) always. A theme that declares `texture: false`, `glow: false`
   * or `sheen: false` sets `data-theme-texture="off"`,
   * `data-theme-glow="off"` or `data-theme-sheen="off"`.
   *
   * A custom theme is read from this browser's copy (`UiThemeStorage`), when
   * the cookie names it: its base's class, its tokens for the resolved mode,
   * its marks and its font links, as `UiThemePainter` sets them. The copy is
   * data this script reads, never text written into it: see
   * `themeDecorations` for why. One that is missing or malformed paints the
   * first theme, as an unknown id does.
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
  protected static readonly colorSchemeBoot = `(function(){try{var m=document.cookie.match(/(?:^|;\\s*)alepha-ui=([^;]+)/);var s=m?JSON.parse(decodeURIComponent(m[1])):{};var mode=s.mode||"system";var dark=mode==="dark"||(mode==="system"&&window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches);var r=document.documentElement;if(dark)r.classList.add("dark");var c=null;try{var k=JSON.parse(localStorage.getItem("${UiThemeStorage.KEY}")),h=k&&k.theme;if(h&&h.id===s.theme&&typeof k.userId==="string"&&typeof h.label==="string"&&typeof h.base==="string"&&/^[\\w-]+$/.test(h.base))c=h;}catch(e){}var n=c?c.base:s.theme;if(n&&n!=="default")r.classList.add("theme-"+n);r.setAttribute("data-color-mode",mode);r.setAttribute("data-sidebar",s.sidebar&&s.sidebar.collapsed?"collapsed":"expanded");if(s.sidebar&&s.sidebar.width>0)r.style.setProperty("--alepha-sidebar-width",s.sidebar.width+"px");var v=s.vision==="cvd"?"cvd":"normal";if(v==="cvd")r.classList.add("cvd");r.setAttribute("data-vision",v);var e=document.getElementById("alepha-themes"),l=e?JSON.parse(e.textContent):[],t=l.find(function(x){return x[0]===(s.theme||"default")})||l[0];if(c)t=[c.id,c.texture===false,c.glow===false,c.sheen===false];if(t&&t[1])r.setAttribute("data-theme-texture","off");if(t&&t[2])r.setAttribute("data-theme-glow","off");if(t&&t[3])r.setAttribute("data-theme-sheen","off");if(c){var o=[],q=(c.tokens||{})[dark?"dark":"light"]||{};for(var p in q)if(/^--[\\w-]+$/.test(p)&&typeof q[p]==="string"&&!(v==="cvd"&&/^--(success|warning|danger|chart|series)(-|$)/.test(p))){r.style.setProperty(p,q[p]);o.push(p);}r.setAttribute("data-theme-custom",o.join(" "));var f=function(u,i){if(typeof u!=="string"||!/^\\/(?![/\\\\])[\\w\\-./?=&%~@+,]*$/.test(u))return;var a=document.createElement("link");a.rel="stylesheet";a.href=u;if(i)a.id="alepha-theme-fonts";else a.setAttribute("data-alepha-theme-font","");document.head.appendChild(a);};f(c.fontHref,1);(c.fontHrefs||[]).forEach(function(u){f(u);});}}catch(e){}})();`;

  /**
   * What the boot script needs of the theme list, in a data block it reads by
   * id: `[id, texture off, glow off, sheen off]` for each theme, in the list's order,
   * since an unknown id follows the first theme (as in `ColorScheme`). Empty
   * when no theme turns anything off.
   *
   * ⚠️ Never inside the script itself: a Content Security Policy allows that
   * script by the hash of its exact text, so it has to stay constant. A data
   * block is not governed by the policy.
   */
  protected themeDecorations(): Head {
    const themes = this.alepha.store.get(uiThemeListAtom) ?? [];
    if (
      !themes.some(
        (it) => it.texture === false || it.glow === false || it.sheen === false,
      )
    ) {
      return {};
    }
    const content = JSON.stringify(
      themes.map((it) => [
        it.id,
        it.texture === false ? 1 : 0,
        it.glow === false ? 1 : 0,
        it.sheen === false ? 1 : 0,
      ]),
    );
    return {
      script: [{ id: "alepha-themes", type: "application/json", content }],
    };
  }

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

  /**
   * A function, so it reads the theme list at each render: an app fills the
   * list on boot, after this class exists. Declared before `head`, whose
   * script reads the block as it runs.
   */
  themes = $head(() => this.themeDecorations());

  head = $head({
    script: [{ content: UiPersistence.colorSchemeBoot }],
  });
}
