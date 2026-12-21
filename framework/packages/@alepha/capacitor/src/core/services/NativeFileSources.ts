import { $hook, $inject, Alepha, AlephaError } from "alepha";
import { $logger } from "alepha/logger";
import { FileSources } from "alepha/react";

import { CapacitorConfigProvider } from "../providers/CapacitorConfigProvider.ts";
import { ShareProvider } from "../providers/ShareProvider.ts";
import { NativeSession } from "./NativeSession.ts";

/**
 * The API's files inside a native shell.
 *
 * The page is served by the WebView itself (`capacitor://localhost`), so
 * `/api/files/:id` names nothing there, and an `<img>` cannot send the
 * session's token. Every URL under `/api/` is therefore requested from the
 * config's `apiUrl` with the token in the `Authorization` header, never in
 * the URL, and shown from memory:
 *
 * - {@link acquire} keeps one copy of a file however many elements show it,
 *   and the last {@link idleLimit} nothing shows, for a list scrolled back;
 * - signing out drops them all;
 * - {@link open}, and a click on a link to such a file, offers it through the
 *   phone's share sheet ({@link ShareProvider}), which saves it or opens it
 *   in another app. So does a download the page made itself (`blob:`).
 *
 * Any other URL is left to the WebView, and gets no token.
 *
 * Installed by `AlephaCapacitor` in a native shell.
 */
export class NativeFileSources extends FileSources {
  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly config = $inject(CapacitorConfigProvider);
  protected readonly share = $inject(ShareProvider);

  /**
   * How many files are kept once nothing shows them.
   */
  public idleLimit = 60;

  protected readonly held = new Map<string, HeldFile>();

  protected readonly onReady = $hook({
    on: "ready",
    handler: () => {
      // On `<html>`: after every React handler, which may open the file its
      // own way, and before the router's on `document`, which would take the
      // link for a page.
      globalThis.document?.documentElement.addEventListener(
        "click",
        this.onClick,
      );
    },
  });

  protected readonly onStop = $hook({
    on: "stop",
    handler: () => {
      globalThis.document?.documentElement.removeEventListener(
        "click",
        this.onClick,
      );
    },
  });

  protected readonly onLogout = $hook({
    on: "react:auth:logout:before",
    handler: () => {
      for (const url of this.held.keys()) {
        this.drop(url);
      }
    },
  });

  public override direct(url: string): string | undefined {
    return this.target(url) ? undefined : url;
  }

  public override async acquire(url: string): Promise<string> {
    const [key, fragment] = this.split(url);
    let held = this.held.get(key);
    if (!held) {
      held = { shown: 0, source: this.load(key) };
      this.held.set(key, held);
      held.source.catch(() => {
        // Asked for again, it is tried again.
        if (this.held.get(key) === held) {
          this.held.delete(key);
        }
      });
    }
    held.shown++;
    return (await held.source) + fragment;
  }

  public override release(url: string): void {
    const [key] = this.split(url);
    const held = this.held.get(key);
    if (!held) {
      return;
    }
    held.shown--;
    if (held.shown > 0) {
      return;
    }
    // Put back last: the first idle ones are the oldest.
    this.held.delete(key);
    this.held.set(key, held);
    const idle = [...this.held].filter(([, it]) => it.shown <= 0);
    for (const [old] of idle.slice(0, -this.idleLimit)) {
      this.drop(old);
    }
  }

  public override async fetch(
    url: string,
    init: RequestInit = {},
  ): Promise<Response> {
    const target = this.target(url);
    if (!target) {
      return await super.fetch(url, init);
    }
    const headers = new Headers(init.headers);
    const token = await this.session().accessToken();
    if (token) {
      headers.set("authorization", `Bearer ${token}`);
    }
    return await fetch(target, { ...init, headers, credentials: "omit" });
  }

  public override async open(url: string, name?: string): Promise<void> {
    if (!this.target(url)) {
      return await super.open(url, name);
    }
    await this.offer(this.read(url), url, name);
  }

  protected async offer(
    file: Promise<Blob>,
    url: string,
    name?: string | null,
  ): Promise<void> {
    const blob = await file;
    await this.share.file(blob, name || this.nameOf(url, blob.type));
  }

  protected async made(url: string): Promise<Blob> {
    const response = await fetch(url);
    return await response.blob();
  }

  /**
   * The API's own URL for a path under `/api/`, or nothing for any other URL.
   */
  protected target(url: string): string | undefined {
    const apiUrl = this.config.get()?.apiUrl;
    if (!apiUrl) {
      return undefined;
    }
    try {
      const asked = new URL(url, apiUrl);
      return asked.origin === new URL(apiUrl).origin &&
        asked.pathname.startsWith("/api/")
        ? asked.href
        : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Looked up when a file is asked for: the session is built with the module
   * this service belongs to.
   */
  protected session(): NativeSession {
    return this.alepha.inject(NativeSession);
  }

  protected async load(url: string): Promise<string> {
    return URL.createObjectURL(await this.read(url));
  }

  protected async read(url: string): Promise<Blob> {
    const response = await this.fetch(url);
    if (!response.ok) {
      throw new AlephaError(`The file was not served (${response.status})`);
    }
    return await response.blob();
  }

  protected drop(url: string): void {
    const held = this.held.get(url);
    this.held.delete(url);
    held?.source.then(
      (source) => URL.revokeObjectURL(source),
      () => {},
    );
  }

  /**
   * The fragment stays with the element: `#t=0.1` picks a video's frame.
   */
  protected split(url: string): [key: string, fragment: string] {
    const at = url.indexOf("#");
    return at < 0 ? [url, ""] : [url.slice(0, at), url.slice(at)];
  }

  protected readonly onClick = (event: MouseEvent): void => {
    const link =
      event.target instanceof Element && event.target.closest("a[href]");
    if (event.defaultPrevented || !link) {
      return;
    }
    const url = link.getAttribute("href")!;
    // A file the page made: the WebView downloads none.
    const made = url.startsWith("blob:") && link.hasAttribute("download");
    if (!made && !this.target(url)) {
      return;
    }
    event.preventDefault();
    const name = link.getAttribute("download") || link.getAttribute("title");
    // Requested at once: the page may let go of a blob right after the click.
    const file = made ? this.made(url) : this.read(url);
    this.offer(file, url, name).catch((error) =>
      this.log.error("The file could not be opened", error),
    );
  };

  protected nameOf(url: string, type: string): string {
    const last = this.split(url)[0].split("?")[0].split("/").at(-1) || "file";
    if (/\.\w+$/.test(last)) {
      return last;
    }
    const kind = type.split(";")[0].split("/").at(-1) ?? "";
    const extension = { plain: "txt", markdown: "md", jpeg: "jpg" }[kind];
    const guessed = extension ?? (/^\w{2,5}$/.test(kind) ? kind : undefined);
    return guessed ? `${last}.${guessed}` : last;
  }
}

/**
 * A file in memory, and how many elements show it.
 */
export interface HeldFile {
  shown: number;
  source: Promise<string>;
}
