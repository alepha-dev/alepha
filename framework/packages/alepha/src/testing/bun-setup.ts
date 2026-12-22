import { Miniflare as Base } from "miniflare";
// Bun's fetch ignores the undici dispatcher miniflare relies on: call its own listener instead.
export class Miniflare extends Base {
  constructor(o: any) {
    super(o);
    (this as any).dispatchFetch = async (input: any, init?: any) => {
      const u = new URL(String(input?.url ?? input));
      const to = new URL(u.pathname + u.search, await this.ready);
      const headers = new Headers(init?.headers ?? input?.headers);
      headers.set("MF-Original-URL", u.href);
      if (init?.cf) headers.set("MF-CF-Blob", JSON.stringify(init.cf));
      if (typeof init?.body === "string" && !headers.has("content-type"))
        headers.set("content-type", "text/plain;charset=UTF-8");
      return fetch(to, { ...init, headers });
    };
  }
}
