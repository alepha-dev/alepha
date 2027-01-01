import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, extname, resolve } from "node:path";

import { $inject } from "alepha";

import { BuildClientTask } from "../tasks/BuildClientTask.ts";
import { BunParser } from "./BunParser.ts";

/**
 * Names the files a module or a stylesheet points at.
 *
 * ⚠️ The name is a hash of the content, taken here and not by `Bun.build`: a
 * component's `import logo from "./logo.png"` is a URL the server renders and
 * the browser renders again, and the two bundles (and the prerender, which
 * bundles nothing) have to agree on it. Only the client build writes the file.
 */
export class BunAssets {
  /**
   * The files an import turns into a URL.
   */
  public static readonly FILTER =
    /\.(png|jpe?g|jfif|gif|svg|ico|webp|avif|woff2?|ttf|otf|eot|mp4|webm|ogg|mp3|wav|flac|aac|opus|mov|m4a|vtt|webmanifest|pdf)$/i;

  protected readonly parser = $inject(BunParser);

  /**
   * `asset.<hash>.<ext>` for a file's content.
   */
  public static nameOf(bytes: Uint8Array | string, ext: string): string {
    const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 8);
    return `${BuildClientTask.HASHED_PREFIXES.asset}${hash}${ext}`;
  }

  /**
   * A file's content as a data URL. `BunRuntimePlugin` writes the same one.
   *
   * An SVG stays text: base64 hides its repetitions from gzip and brotli.
   */
  public static inline(path: string): string {
    const bytes = readFileSync(path);
    if (extname(path) === ".svg") {
      const text = bytes.toString().replace(/[%#<>"\s]/g, encodeURIComponent);
      return `data:image/svg+xml,${text}`;
    }
    return `data:${Bun.file(path).type};base64,${bytes.toString("base64")}`;
  }

  /**
   * Record a file in `emitted` and return its name.
   */
  public add(path: string, emitted: Map<string, Uint8Array>): string {
    const bytes = readFileSync(path);
    const name = BunAssets.nameOf(bytes, extname(path));
    emitted.set(name, bytes);
    return name;
  }

  /**
   * Point every relative `url(...)` of a stylesheet at its emitted file, or at
   * its content when `inline`. An absolute one is a file of the public folder,
   * left alone.
   */
  public rewriteUrls(opts: {
    css: string;
    path: string;
    base: string;
    emitted: Map<string, Uint8Array>;
    inline?: boolean;
  }): string {
    return opts.css.replace(
      /\burl\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]+))\s*\)/g,
      (match, double?: string, single?: string, bare?: string) => {
        const url = double ?? single ?? bare ?? "";
        if (!url || /^(\/|#|[a-z][a-z0-9+.-]*:)/i.test(url)) {
          return match;
        }
        const [, file, suffix] = /^([^?#]*)(.*)$/.exec(url) ?? [];
        if (!file || file.endsWith(".css")) {
          return match;
        }
        const from = dirname(opts.path);
        const found =
          this.parser.resolve(resolve(from, file), from) ??
          this.parser.resolve(file, from);
        if (!found) {
          return match;
        }
        if (opts.inline) {
          return `url("${BunAssets.inline(found)}")`;
        }
        return `url("${opts.base}${this.add(found, opts.emitted)}${suffix}")`;
      },
    );
  }
}
