/**
 * Prototype: `alepha dev` on Bun alone, with no hot reload.
 *
 * An edit only marks the app stale. The next request rebuilds the client bundle
 * and restarts the app, then is answered: thirty edits cost one rebuild, and a
 * request never sees old code.
 *
 * usage: bun dev.ts <appDir> <port>
 */
import { existsSync, realpathSync, watch } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { basename, join, resolve } from "node:path";

const app = resolve(process.argv[2]!);
const port = Number(process.argv[3] ?? 5173);
const inner = port + 1;
const log = (message: string) => console.log(`[dev] ${message}`);
process.chdir(app);

const first = (...files: string[]) =>
  files.map((it) => join(app, it)).find((it) => existsSync(it));
const server = first("src/main.server.ts", "src/main.ts")!;
const browser = first("src/main.browser.ts", "src/main.ts")!;
const style = first("src/main.css");

const gen = join(app, "node_modules/.alepha-bun");
await mkdir(gen, { recursive: true });
const name = browser.split("/").pop()!.replace(/\.ts$/, "");
// The names are stable, so the app boots while the client bundles.
const head = [
  ...(style ? ['<link rel="stylesheet" href="/_dev/main.css">'] : []),
  `<script type="module" src="/_dev/${name}.js"></script>`,
].join("\n");
await Bun.write(
  join(gen, "stub.ts"),
  `Bun.plugin({ name: "alepha-dev", setup(b) {
  b.onLoad({ filter: /\\.client\\.[cm]?[jt]sx?$/ }, () => ({ contents: "export default function ClientModule() { return null }", loader: "js" }));
  b.onLoad({ filter: /\\.css$/ }, () => ({ contents: "export default {}", loader: "js" }));
} });\n`,
);
await Bun.write(
  join(gen, "child.ts"),
  `import ${JSON.stringify(server)};
(globalThis as any).__alepha.set("alepha.react.ssr.manifest", { devHead: ${JSON.stringify(head)} });\n`,
);

const client = join(gen, "client");
await rm(client, { recursive: true, force: true });
let inputs = new Set<string>();

/** In a process of its own: the bundler's memory goes back when it exits. */
const bundle = async () => {
  const s = performance.now();
  const bundler = Bun.spawn(
    [
      process.execPath,
      join(import.meta.dir, "client.ts"),
      app,
      client,
      browser,
      ...(style ? [style] : []),
    ],
    { cwd: app, stdout: "pipe", stderr: "pipe" },
  );
  const [stdout, stderr, exit] = await Promise.all([
    new Response(bundler.stdout).text(),
    new Response(bundler.stderr).text(),
    bundler.exited,
  ]);
  if (exit) throw new Error(stderr);
  inputs = new Set(JSON.parse(stdout));
  log(`client bundled in ${Math.round(performance.now() - s)}ms`);
};

let child: Bun.Subprocess | undefined;
const boot = async () => {
  const s = performance.now();
  child?.kill();
  await child?.exited;
  const next = Bun.spawn(
    [
      process.execPath,
      "--preload",
      join(gen, "stub.ts"),
      join(gen, "child.ts"),
    ],
    {
      cwd: app,
      stdout: "inherit",
      stderr: "inherit",
      env: {
        ...process.env,
        SERVER_PORT: String(inner),
        NODE_ENV: "development",
      },
    },
  );
  child = next;
  for (;;) {
    if (next.exitCode !== null) {
      throw new Error(`The app exited with code ${next.exitCode}, see its log`);
    }
    try {
      const response = await fetch(`http://localhost:${inner}/__ping`);
      await response.arrayBuffer();
      if (response.status !== 503) break;
    } catch {
      // not listening yet
    }
    await Bun.sleep(5);
  }
  log(`app ready in ${Math.round(performance.now() - s)}ms`);
};

/** What changed since the last build; `undefined` before the first one. */
let edited: Set<string> | undefined;
let work: Promise<void> | undefined;
let failure: string | undefined;
let started = false;

/** Brings the client and the app up to date, once for every waiting request. */
const fresh = (): Promise<void> => {
  if (work) return work;
  if (started && !edited) return Promise.resolve();
  const changes = edited;
  const retry = failure !== undefined;
  edited = undefined;
  const both =
    !started ||
    retry ||
    [...changes!].some((it) => inputs.has(it) || it.endsWith(".css"));
  started = true;
  work = Promise.allSettled([both ? bundle() : undefined, boot()])
    .then((results) => {
      const errors = results.flatMap((it) =>
        it.status === "rejected"
          ? [String(it.reason?.message ?? it.reason)]
          : [],
      );
      failure = errors.length ? errors.join("\n\n") : undefined;
      if (failure) log(failure);
    })
    .finally(() => {
      work = undefined;
    });
  return work;
};

Bun.serve({
  port,
  idleTimeout: 60,
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/_dev/")) {
      await work;
      const file = Bun.file(
        join(client, basename(decodeURIComponent(url.pathname))),
      );
      const found = await file.exists();
      return new Response(found ? file : null, {
        status: found ? 200 : 404,
        headers: { "cache-control": "no-store" },
      });
    }
    // An edit made during a rebuild needs another one.
    while (work || edited || !started) await fresh();
    if (failure) return new Response(failure, { status: 500 });
    const headers = new Headers(request.headers);
    headers.delete("accept-encoding");
    return fetch(`http://localhost:${inner}${url.pathname}${url.search}`, {
      method: request.method,
      headers,
      body: request.body,
      redirect: "manual",
    });
  },
});

const pkg = await Bun.file(join(app, "package.json")).json();
const workspaces = Object.entries({
  ...pkg.dependencies,
  ...pkg.devDependencies,
})
  .filter(([, version]) => String(version).startsWith("workspace:"))
  .flatMap(([dependency]) => {
    try {
      const file = Bun.resolveSync(`${dependency}/package.json`, app);
      return [realpathSync(file.replace(/\/package\.json$/, ""))];
    } catch {
      return [];
    }
  });
for (const root of [app, ...workspaces]) {
  const src = join(root, "src");
  if (!existsSync(src)) continue;
  watch(src, { recursive: true }, (_, file) => {
    if (!file || !/\.([cm]?[jt]sx?|css|json)$/.test(file)) return;
    if (/\.spec\./.test(file)) return;
    (edited ??= new Set()).add(join(src, file));
  });
}

log(
  `http://localhost:${port}, watching ${workspaces.length + 1} packages, no hot reload`,
);
await fresh();
const stop = () => {
  child?.kill();
  process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
