import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Script } from "node:vm";

import { Alepha, AlephaError } from "alepha";
import { BuildPipeline } from "alepha/cli";
import { $serviceWorker, AlephaReactOffline } from "alepha/react/offline";
import { $page } from "alepha/react/router";
import { FileSystemProvider, NodeFileSystemProvider } from "alepha/system";
import { afterEach, describe, it } from "vitest";

import { BuildServiceWorkerScriptsTask } from "../tasks/BuildServiceWorkerScriptsTask.ts";

describe("BuildServiceWorkerScriptsTask", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  /**
   * A project whose worker script shares a constant with the app's code.
   */
  const project = () => {
    const root = mkdtempSync(join(tmpdir(), "alepha-sw-scripts-"));
    dirs.push(root);
    mkdirSync(join(root, "src/sw"), { recursive: true });
    writeFileSync(
      join(root, "src/uploads.ts"),
      'export const SYNC_TAG = "queued-uploads-v3";\n',
    );
    writeFileSync(
      join(root, "src/sw/sync.ts"),
      [
        'import { SYNC_TAG } from "../uploads.ts";',
        "declare const self: { addEventListener(type: string, fn: (event: { tag: string }) => void): void };",
        'self.addEventListener("sync", (event) => {',
        "  if (event.tag === SYNC_TAG) {",
        '    console.log("retry");',
        "  }",
        "});",
        "",
      ].join("\n"),
    );
    return root;
  };

  const taskOnDisk = () =>
    Alepha.create()
      .with({ provide: FileSystemProvider, use: NodeFileSystemProvider })
      .inject(BuildServiceWorkerScriptsTask);

  const contextFor = (root: string, importScripts: string[]) => {
    class App {
      offline = $serviceWorker({ importScripts });
      home = $page({ path: "/", component: () => "Home" });
    }
    const app = Alepha.create().with(AlephaReactOffline);
    app.inject(App);
    return {
      app,
      ctx: {
        alepha: app,
        root,
        options: {},
        flags: {},
        run: async (task: { handler: () => Promise<void> }) => task.handler(),
      } as any,
    };
  };

  it("bundles a TypeScript entry and what it imports into one classic script in dist/public", async ({
    expect,
  }) => {
    const root = project();
    const { app, ctx } = contextFor(root, ["src/sw/sync.ts", "/push.js"]);
    const task = taskOnDisk();

    await task.run(ctx);

    const file = ctx.serviceWorkerScripts["src/sw/sync.ts"];
    expect(file).toMatch(/^asset\.[0-9a-f]{8}\.js$/);
    expect(Object.keys(ctx.serviceWorkerScripts)).toEqual(["src/sw/sync.ts"]);

    const code = await readFile(join(root, "dist/public", file), "utf8");
    // The shared constant is inlined, and nothing is left to import.
    // A classic script: `importScripts` cannot load a module (rolldown 1.5.1's
    // minifier unwraps an IIFE with no local bindings, so parse and run it as
    // a classic script rather than matching a literal `(function(){` prefix).
    expect(code).toContain("queued-uploads-v3");
    expect(code).not.toMatch(/\bimport\s*[{(*"']/);
    expect(code).not.toMatch(/\bexport\s/);
    const listeners = new Map<string, (event: { tag: string }) => void>();
    const logs: string[] = [];
    new Script(code).runInNewContext({
      self: {
        addEventListener: (
          type: string,
          fn: (event: { tag: string }) => void,
        ) => {
          listeners.set(type, fn);
        },
      },
      console: { log: (msg: string) => logs.push(msg) },
    });
    listeners.get("sync")?.({ tag: "queued-uploads-v3" });
    expect(logs).toEqual(["retry"]);

    // Handed to the container the prerender renders /sw.js from, which
    // names it in place of the entry ($serviceWorker.spec.ts).
    expect(
      app.store.get(BuildServiceWorkerScriptsTask.STATE_KEY as never),
    ).toEqual({
      "src/sw/sync.ts": file,
    });
  });

  // A task the module does not list reached the module through what it injects,
  // while it was itself being created.
  it("can be the first of the CLI's services created", ({ expect }) => {
    const alepha = Alepha.create();
    alepha.inject(BuildServiceWorkerScriptsTask);
    expect(alepha.has(BuildPipeline)).toBe(true);
  });

  it("fails the build on a missing entry", async ({ expect }) => {
    const root = project();
    const { ctx } = contextFor(root, ["src/sw/missing.ts"]);
    const task = taskOnDisk();

    await expect(task.run(ctx)).rejects.toThrow(AlephaError);
    await expect(task.run(ctx)).rejects.toThrow(/src\/sw\/missing\.ts/);
  });

  it("refuses an entry outside the project root", async ({ expect }) => {
    const root = project();
    const { ctx } = contextFor(root, ["../outside.ts"]);

    await expect(taskOnDisk().run(ctx)).rejects.toThrow(
      /outside the project root/,
    );
  });

  it("bundles an entry that also exports", async ({ expect }) => {
    const root = project();
    writeFileSync(
      join(root, "src/sw/shared.ts"),
      'export const VERSION = "v-shared-7";\nconsole.log(VERSION);\n',
    );
    const code = await taskOnDisk().bundle(root, "src/sw/shared.ts");

    expect(code).toContain("v-shared-7");
    expect(code).not.toMatch(/\bexport\b/);
  });

  it("leaves public/ files and URLs alone", ({ expect }) => {
    expect(
      ["/sync.js", "push.js", "https://cdn.example.app/a.ts", "src/a.mts"].map(
        (it) => BuildServiceWorkerScriptsTask.isSourceEntry(it),
      ),
    ).toEqual([false, false, false, true]);
  });
});
