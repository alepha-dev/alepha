import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Miniflare } from "miniflare";
import { build } from "vite";
import { describe, expect, it } from "vitest";

import { dispatchToWorkerd } from "../../../ai/core/__tests__/workerdHarness.ts";

describe("native actor workerd persistence", () => {
  it("recovers disk state after a full runtime restart, isolates instances and avoids recursive app startup", async () => {
    const dir = await mkdtemp(join(tmpdir(), "alepha-actor-"));
    // Resolve framework imports from this workspace while emitting outside the source tree.
    const entry = join(process.cwd(), "node_modules/.alepha/actor-runtime.ts");
    await mkdir(join(process.cwd(), "node_modules/.alepha"), {
      recursive: true,
    });
    await writeFile(
      entry,
      `
import { $atom, $hook, Alepha, AlephaError, run, z } from "alepha";
import { $actor, ActorCodec, ActorHostRuntime, AlephaActorDurableObject as NativeActor } from "alepha/actor";
class App {
 counter = $actor({ atom: $atom({ name: "counter", schema: z.integer(), default: 0 }), methods: { add: (s, n = 1) => s+n, fail: () => { throw new AlephaError("refused"); }, invalid: () => 0.5 } });
 session = $actor({ atom: $atom({ name: "nested", schema: z.object({ names: z.array(z.text()) }), default: { names: [] } }), methods: { append: (s, name) => ({ names: [...s.names, name] }) } });
 ttl = $actor({ atom: $atom({ name: "ttl", schema: z.integer(), default: 0 }), methods: { set: (_, until) => until }, expiresAt: (s) => (s > 0 ? s : undefined) });
 start = $hook({ on: "start", handler: () => this.counter.get("startup").add(10) });
}
const app = run(Alepha.create().with(App));
// Test-only read of raw storage, around the real host and its alarm().
export class AlephaActorDurableObject extends NativeActor {
 async dump() { return (await this.ctx.storage.get("actor")) ?? null; }
}
export default { async fetch(request, env) {
 ActorHostRuntime.resolve(env);
 const input = await request.json();
 try {
  if (input.dump) {
   const identity = app.inject(ActorCodec).identity(env.APP_NAME, input.name, input.key);
   return Response.json(await env.ALEPHA_ACTOR.get(env.ALEPHA_ACTOR.idFromName(identity)).dump());
  }
  if (input.raw) {
   const identity = app.inject(ActorCodec).identity(env.APP_NAME, input.name ?? "counter", input.key);
   const stub = env.ALEPHA_ACTOR.get(env.ALEPHA_ACTOR.idFromName(input.target ?? identity));
   const reply = JSON.parse(await stub.executeActor(identity, { name: input.name ?? "counter", key: input.key, method: input.method, args: input.args ?? [] }));
   if (reply.error) throw new Error(reply.error.message);
   return Response.json(reply.value);
  }
  if (input.start) { await app.start(); return Response.json(await app.inject(App).counter.get("startup").read()); }
  let actor = app.inject(App)[input.actor ?? "counter"]; if (input.key !== undefined) actor = actor.get(input.key);
  return Response.json(await (input.method ? actor[input.method](...(input.args ?? [])) : actor.read()));
 } catch (error) { return Response.json({ error: error.message, name: error.name }, { status: 400 }); }
} };
`,
    );
    let runtime: Miniflare | undefined;
    let script = "";
    const boot = (namespace = "fixture") =>
      new Miniflare({
        port: 0,
        telemetry: { enabled: false },
        resourcePersistencePath: join(dir, "state"),
        workers: [
          {
            config: {
              name: "actor-fixture",
              // The date `alepha build` writes, always: runtime semantics move
              // with it. At 2025-11-17 DO RPC rewrote a thrown error's message
              // ("AlephaError: refused") and a spec on 2026-10-01 hid that.
              compatibilityDate: "2026-11-03",
              compatibilityFlags: ["nodejs_compat"],
              manifest: {
                mainModule: "worker.js",
                modules: { "worker.js": { type: "esm", contents: script } },
              },
              env: {
                ALEPHA_ACTOR: {
                  type: "durable-object",
                  worker: "actor-fixture",
                  exportName: "AlephaActorDurableObject",
                },
                APP_NAME: { type: "json", value: namespace },
              },
              exports: {
                AlephaActorDurableObject: {
                  type: "durable-object",
                  storage: "sqlite",
                },
              },
            },
          },
        ],
      });
    try {
      await build({
        configFile: false,
        publicDir: false,
        logLevel: "silent",
        ssr: {
          noExternal: true,
          resolve: { conditions: ["workerd", "module"] },
        },
        build: {
          ssr: entry,
          outDir: dir,
          emptyOutDir: false,
          minify: false,
          rolldownOptions: {
            external: [/^cloudflare:/, /^node:/],
            output: {
              entryFileNames: "worker.js",
              codeSplitting: false,
              format: "esm",
            },
          },
        },
      });
      script = await readFile(join(dir, "worker.js"), "utf8");
      runtime = boot();
      const call = async (input: unknown) => {
        const response = await dispatchToWorkerd(
          runtime!,
          "http://actor.test/",
          {
            method: "POST",
            body: JSON.stringify(input),
          },
        );
        return { status: response.status, data: await response.json() };
      };
      expect((await call({})).data).toBe(0);
      const values = await Promise.all(
        Array.from({ length: 20 }, () => call({ method: "add" })),
      );
      expect(
        values.map((value) => value.data).sort((a: any, b: any) => a - b),
      ).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
      expect((await call({ key: "default" })).data).toBe(0);
      // The reducer's own message, not DO RPC's "AlephaError: refused".
      expect(await call({ method: "fail" })).toEqual({
        status: 400,
        data: { error: "refused", name: "AlephaError" },
      });
      expect((await call({ method: "invalid" })).status).toBe(400);
      expect((await call({ raw: true, method: "toString" })).status).toBe(400);
      expect((await call({ raw: true, name: "missing" })).status).toBe(400);
      expect((await call({ raw: true, target: "wrong-instance" })).status).toBe(
        400,
      );
      expect((await call({})).data).toBe(20);
      expect(
        (await call({ actor: "session", method: "append", args: ["kept"] }))
          .data,
      ).toEqual({ names: ["kept"] });
      expect((await call({ start: true })).data).toBe(10);
      // Expiry: the alarm deletes an expired actor's storage. Miniflare runs
      // the Durable Object in its own isolate, out of travel()'s reach, so this
      // uses a short real expiry (the alarm fires at expiresAt + 1 s of grace).
      const until = Date.now() + 300;
      expect(
        (await call({ actor: "ttl", method: "set", args: [until] })).data,
      ).toBe(until);
      expect(
        JSON.parse((await call({ dump: true, name: "ttl" })).data as string),
      ).toMatchObject({ version: 2, expiresAt: until });
      let stored: unknown = "pending";
      for (let i = 0; i < 40 && stored !== null; i++) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        stored = (await call({ dump: true, name: "ttl" })).data;
      }
      expect(stored).toBeNull();
      expect((await call({ actor: "ttl" })).data).toBe(0);
      await runtime.dispose();
      runtime = boot();
      expect((await call({ raw: true, name: "missing" })).status).toBe(400);
      expect((await call({ raw: true, target: "wrong-instance" })).status).toBe(
        400,
      );
      expect((await call({})).data).toBe(20);
      expect((await call({ actor: "session" })).data).toEqual({
        names: ["kept"],
      });
      expect((await call({ method: "add" })).data).toBe(21);
      // A new namespace uses different state on the same persistent disk.
      await runtime.dispose();
      runtime = boot("other");
      expect((await call({})).data).toBe(0);
      const source = await readFile(join(dir, "worker.js"), "utf8");
      expect(source).not.toContain("NodeRedisProvider");
    } finally {
      await runtime?.dispose();
      await rm(dir, { recursive: true, force: true });
      await rm(entry, { force: true });
    }
  }, 60_000);
});
