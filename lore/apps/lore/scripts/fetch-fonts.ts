#!/usr/bin/env node --experimental-strip-types
/**
 * One-shot: download Google Fonts CSS + woff2 subsets into public/fonts/,
 * rewrite gstatic URLs to local paths, strip non-Latin charsets to save
 * bytes. Re-run when ThemesProvider's font list, or the families of
 * `ThemeFonts` (`@lore/core`), change:
 *
 *   yarn fonts
 *
 * What it does:
 *   1. Pre-clean public/fonts/ so stale themes evaporate.
 *   2. For each theme, then for each family alone (`family-<id>.css`, what a
 *      custom theme mixes): fetch CSS, drop every @font-face block whose
 *      preceding charset comment is not `latin` or `latin-ext`, download
 *      only the woff2 files that survive the filter.
 *   3. Cross-check against ThemesProvider.ts — every fontHref declared
 *      there must map to a CSS file we just generated.
 *
 * UA spoof: Google serves woff (older) or woff2 (modern) based on UA;
 * pinning a recent Chrome UA forces woff2.
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { ThemeFonts } from "../../../packages/@lore/core/src/schemas/ThemeFonts.ts";

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

const KEEP_CHARSETS = new Set(["latin", "latin-ext"]);

/**
 * One stylesheet to write: `public/fonts/<id>.css`.
 */
interface Sheet {
  id: string;
  url: string;
}

/**
 * One stylesheet per theme, carrying every face that theme names: text,
 * heading and mono.
 *
 * ⚠️ All three, even when a face repeats across themes. `ColorScheme` swaps
 * a SINGLE `<link>` to the active theme's stylesheet, so a theme whose
 * stylesheet omits its text face has no text face - nothing else is loaded
 * alongside it. Before 2026-09-12 only the heading was fetched here, which
 * was survivable purely because nothing rendered the heading either.
 */
const THEMES: Sheet[] = [
  {
    id: "default",
    url: "https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap",
  },
  {
    id: "forest",
    url: "https://fonts.googleapis.com/css2?family=Spectral:ital,wght@0,400;0,500;0,600;1,400&family=IBM+Plex+Mono:wght@400;500&display=swap",
  },
  {
    id: "lavandula",
    url: "https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600&family=Cinzel:wght@500;700&family=JetBrains+Mono:wght@400;500&display=swap",
  },
  {
    id: "winter",
    url: "https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600&family=Cinzel:wght@500;700&family=JetBrains+Mono:wght@400;500&display=swap",
  },
  {
    id: "tangor",
    url: "https://fonts.googleapis.com/css2?family=Host+Grotesk:wght@300..800&family=IBM+Plex+Mono:wght@400;500&display=swap",
  },
  {
    id: "mona",
    url: "https://fonts.googleapis.com/css2?family=Mona+Sans:wght@400;500;600&family=JetBrains+Mono:wght@400;500&display=swap",
  },
];

/**
 * One stylesheet per family, for a theme that picks its three faces apart.
 * They name the same woff2 files as the theme stylesheets, which are kept
 * whole so a built-in theme still loads one file.
 */
const FAMILIES: Sheet[] = ThemeFonts.ALL.map((font) => ({
  id: `family-${font.id}`,
  url: `https://fonts.googleapis.com/css2?family=${font.google}&display=swap`,
}));

const SHEETS = [...THEMES, ...FAMILIES];

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, "..");
const OUT_DIR = join(REPO_ROOT, "public", "fonts");
const FILES_DIR = join(OUT_DIR, "files");
const THEMES_PROVIDER = join(
  REPO_ROOT,
  "../../packages/@lore/core/src/web/app/services/ThemesProvider.ts",
);

// Only the stylesheets above are regenerated here, one per theme and one per
// family, and nothing else. `public/fonts/` used to also hold a hand-placed `folio.css`
// with Literata behind it, which a recursive wipe kept deleting; that
// stylesheet and its faces are gone - the folio surfaces read the theme's
// own three faces now, so there is no second font pipeline to protect.
for (const sheet of SHEETS) {
  await rm(join(OUT_DIR, `${sheet.id}.css`), { force: true });
}
await mkdir(FILES_DIR, { recursive: true });

const downloaded = new Map<string, string>(); // remote URL -> local path

async function download(remote: string): Promise<string> {
  const cached = downloaded.get(remote);
  if (cached) return cached;
  const m = remote.match(/\/s\/([^/]+)\/[^/]+\/([^/]+\.woff2)$/);
  // alepha-allow no-bare-error: a standalone node script that runs outside any container and imports nothing from alepha
  if (!m) throw new Error(`unexpected gstatic url: ${remote}`);
  const name = `${m[1]}-${m[2]}`;
  const local = `/fonts/files/${name}`;
  const res = await fetch(remote);
  // alepha-allow no-bare-error: a standalone node script that runs outside any container and imports nothing from alepha
  if (!res.ok) throw new Error(`fetch ${remote} -> ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  await writeFile(join(FILES_DIR, name), buf);
  downloaded.set(remote, local);
  return local;
}

/**
 * Filter Google's CSS down to latin + latin-ext charsets. Each block
 * starts with a `/* <charset> *\/` comment immediately before its
 * `@font-face { ... }` declaration.
 */
function filterCharsets(css: string): string {
  const blocks = css.split(/(?=\/\* [^*]+ \*\/\s*@font-face)/);
  return blocks
    .filter((b) => {
      const m = b.match(/^\/\* ([^*]+) \*\//);
      if (!m) return true; // preamble before first block, keep it
      return KEEP_CHARSETS.has(m[1].trim());
    })
    .join("");
}

for (const sheet of SHEETS) {
  console.log(`[${sheet.id}] fetching CSS`);
  const res = await fetch(sheet.url, { headers: { "User-Agent": UA } });
  // alepha-allow no-bare-error: a standalone node script that runs outside any container and imports nothing from alepha
  if (!res.ok) throw new Error(`CSS ${sheet.url} -> ${res.status}`);
  let css = filterCharsets(await res.text());

  const urls = [
    ...new Set(
      [...css.matchAll(/https:\/\/fonts\.gstatic\.com\/[^)]+\.woff2/g)].map(
        (m) => m[0],
      ),
    ),
  ];
  console.log(`[${sheet.id}] ${urls.length} woff2 files (latin only)`);

  for (const u of urls) {
    const local = await download(u);
    css = css.split(u).join(local);
  }
  await writeFile(join(OUT_DIR, `${sheet.id}.css`), css);
}

// Cross-check: every fontHref in ThemesProvider.ts must have been generated.
const provider = await readFile(THEMES_PROVIDER, "utf-8");
const declared = new Set(
  [...provider.matchAll(/fontHref:\s*"\/fonts\/([^"]+\.css)"/g)].map(
    (m) => m[1],
  ),
);
const generated = new Set(THEMES.map((t) => `${t.id}.css`));
const missing = [...declared].filter((f) => !generated.has(f));
if (missing.length > 0) {
  // alepha-allow no-bare-error: a standalone node script that runs outside any container and imports nothing from alepha
  throw new Error(
    `ThemesProvider references CSS that this script doesn't generate: ${missing.join(", ")}. Add them to THEMES or fix the fontHref.`,
  );
}

console.log(
  `Done. ${downloaded.size} unique woff2 files in public/fonts/files/`,
);
