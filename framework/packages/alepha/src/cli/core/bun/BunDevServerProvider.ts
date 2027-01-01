import {
  existsSync,
  type FSWatcher,
  readFileSync,
  realpathSync,
  watch,
} from "node:fs";
import { basename, dirname, join, normalize, resolve, sep } from "node:path";

import { $inject, type Alepha, AlephaError } from "alepha";

import {
  type DevServerOptions,
  ViteDevServerProvider,
} from "../providers/ViteDevServerProvider.ts";
import { BunBundler } from "./BunBundler.ts";
import { BunRuntimePlugin } from "./BunRuntimePlugin.ts";

/**
 * `alepha dev` on Bun alone, with no hot reload.
 *
 * Three parts: this process answers the dev port and bundles the browser's
 * code, and the app runs from its sources in a Bun process of its own.
 *
 * An edit only marks the app stale. The next request rebuilds what changed,
 * restarts the app, and is then answered: thirty edits cost one rebuild, and no
 * request ever sees old code. A build or a boot that fails answers 500 with its
 * error until an edit fixes it.
 */
export class BunDevServerProvider extends ViteDevServerProvider {
  /**
   * The path the browser's bundle is served under.
   */
  protected static readonly BASE = "/_dev/";

  protected readonly bundler = $inject(BunBundler);
  protected readonly runtimePlugin = $inject(BunRuntimePlugin);

  protected front?: Bun.Server<DevSocketData>;
  protected child?: Bun.Subprocess;
  protected watchers: FSWatcher[] = [];
  protected port = 0;
  protected innerPort = 0;
  protected react = false;
  protected baseEnv: Record<string, string | undefined> = {};

  /**
   * The files the last client bundle was made from.
   */
  protected inputs = new Set<string>();

  /**
   * What changed since the last build, `undefined` for nothing.
   */
  protected edited?: Set<string>;
  protected work?: Promise<void>;
  protected started = false;
  protected failure?: Error;

  protected get workDir(): string {
    return join(this.options.root, "node_modules", ".alepha", "bun");
  }

  protected get clientDir(): string {
    return join(this.workDir, "client");
  }

  public override async init(
    options: DevServerOptions,
  ): Promise<Alepha | null> {
    this.options = { ...options, root: realpathSync(options.root) };
    const { root } = this.options;

    await this.envUtils.ensureEnvFile(root);
    await this.envUtils.ensureDevEnvFile(root);
    await this.snapshotEnv();

    this.port = Number(process.env.SERVER_PORT || options.port || 5173);
    if (this.port === 0) {
      this.port = await this.findFreePort();
    }
    this.innerPort = await this.findFreePort();
    this.devMeta = await this.metaResolver.resolve({
      root,
      runtime: "bun",
      dev: true,
      override: this.metaOverride,
    });

    await this.fs.rm(this.workDir, { recursive: true, force: true });
    await this.fs.mkdir(this.clientDir, { recursive: true });

    this.listenFront();
    this.watchSources();

    await this.fresh();
    while (this.failure) {
      await this.onStartupError(this.failure);
      await this.nextEdit();
      await this.fresh();
    }
    return null;
  }

  public override async start(): Promise<void> {
    const url = `http://${this.announcedHost()}:${this.port}/`;
    this.log.info(`Listening on ${this.colors.set("CYAN", url)}`);
    await this.writeStateFile({ status: "ready", url, port: this.port });
    console.log(`alepha dev: ready url=${url} pid=${process.pid}`);
  }

  public override async close(): Promise<void> {
    for (const watcher of this.watchers) {
      watcher.close();
    }
    this.watchers = [];
    await this.stopChild();
    await this.front?.stop(true);
    this.front = undefined;
  }

  protected override async destroyAlepha(): Promise<void> {
    await this.close();
  }

  protected override async onStartupError(err: unknown): Promise<void> {
    if (this.options.exitOnStartupError) {
      await this.close();
    }
    await super.onStartupError(err);
  }

  /**
   * Bun's traces already name the sources.
   */
  protected override fixStacktrace(): void {}

  /**
   * Mark everything stale, for a caller that changed what no watcher sees.
   */
  public override reload(): void {
    this.edit(this.options.entry.browser ?? this.options.entry.server);
    this.inputs.add(this.options.entry.browser ?? this.options.entry.server);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Keeping up with the sources
  // ---------------------------------------------------------------------------------------------------------------

  /**
   * Bring the bundle and the app up to date, once for every waiting request.
   */
  protected async fresh(): Promise<void> {
    while (this.work || this.edited || !this.started) {
      this.work ??= this.rebuild().finally(() => {
        this.work = undefined;
      });
      await this.work;
    }
  }

  protected async rebuild(): Promise<void> {
    const edits = this.edited;
    const client =
      !this.started ||
      !!this.failure ||
      [...(edits ?? [])].some(
        (it) => this.inputs.has(it) || it.endsWith(".css"),
      );
    this.edited = undefined;
    this.started = true;
    const since = performance.now();

    // A browser entry of its own says there is a client. Without one, only the
    // app knows, once it runs.
    const { browser, server } = this.options.entry;
    const known = !!browser && browser !== server;
    const results = await Promise.allSettled([
      client && (known || this.react) ? this.bundleClient() : undefined,
      this.boot(),
    ]);
    if (client && !known && this.react && this.inputs.size === 0) {
      results.push(...(await Promise.allSettled([this.bundleClient()])));
    }

    const failed = results.find((it) => it.status === "rejected");
    const recovered = this.failure && !failed;
    this.failure = failed
      ? failed.reason instanceof Error
        ? failed.reason
        : new AlephaError(String(failed.reason))
      : undefined;
    if (!this.front) {
      return;
    }
    if (this.failure && edits) {
      this.logError("Reload failed", this.failure);
    } else if (edits && !this.failure) {
      const ms = Math.round(performance.now() - since);
      console.log(
        this.colors.set(
          "GREY_DARK",
          `  ${recovered ? "fixed" : "reloaded"} in ${ms}ms (${client ? "client and server" : "server"})`,
        ),
      );
    }
  }

  protected edit(path: string): void {
    (this.edited ??= new Set()).add(path);
    this.onEdit?.();
    // Nobody may be waiting on a broken app: try again at once.
    if (this.failure && !this.onEdit) {
      void this.fresh();
    }
  }

  protected onEdit?: () => void;

  protected nextEdit(): Promise<void> {
    return new Promise((done) => {
      this.onEdit = () => {
        this.onEdit = undefined;
        done();
      };
      if (this.edited) {
        this.onEdit();
      }
    });
  }

  /**
   * Watch the app's `src`, those of its workspace packages and theirs, and the
   * app's `.env` files.
   */
  protected watchSources(): void {
    const { root } = this.options;
    for (const dir of this.workspaceDirs(root)) {
      const src = join(dir, "src");
      if (!existsSync(src)) {
        continue;
      }
      this.watchers.push(
        watch(src, { recursive: true }, (_, file) => {
          if (file && !/(\.spec\.|__tests__|(^|[\\/])\.|~$)/.test(file)) {
            this.edit(join(src, file));
          }
        }),
      );
    }
    this.watchers.push(
      watch(root, (_, file) => {
        if (file?.startsWith(".env")) {
          this.edit(join(root, file));
        }
      }),
    );
  }

  protected workspaceDirs(dir: string, seen = new Set<string>()): Set<string> {
    if (seen.has(dir)) {
      return seen;
    }
    seen.add(dir);
    let pkg: Record<string, Record<string, string> | undefined>;
    try {
      pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    } catch {
      return seen;
    }
    const ranges = Object.entries({
      ...pkg.devDependencies,
      ...pkg.dependencies,
    });
    for (const [name, range] of ranges) {
      if (!String(range).startsWith("workspace:")) {
        continue;
      }
      for (let at = dir; ; at = dirname(at)) {
        const linked = join(at, "node_modules", name);
        if (existsSync(linked)) {
          this.workspaceDirs(realpathSync(linked), seen);
          break;
        }
        if (dirname(at) === at) {
          break;
        }
      }
    }
    return seen;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // The browser's bundle
  // ---------------------------------------------------------------------------------------------------------------

  protected async bundleClient(): Promise<void> {
    const { root, entry } = this.options;
    const browser = resolve(root, entry.browser ?? entry.server);
    const bundle = await this.bundler.build({
      root,
      side: "client",
      mode: "development",
      entrypoints: [
        browser,
        ...(entry.style ? [resolve(root, entry.style)] : []),
      ],
      outDir: this.clientDir,
      publicPath: BunDevServerProvider.BASE,
      // The entries keep one name, so the app boots while they are bundled.
      naming: {
        entry: "[name].[ext]",
        chunk: "chunk.[hash].[ext]",
        asset: "asset.[hash].[ext]",
      },
      sourcemap: "linked",
      define: {
        ...(this.devMeta ? this.metaResolver.define(this.devMeta) : {}),
        ...this.options.define,
      },
    });
    await Promise.all(
      [...bundle.emitted].map(([name, bytes]) =>
        Bun.write(join(this.clientDir, name), bytes),
      ),
    );
    this.inputs = bundle.inputs;
  }

  /**
   * The tags of the bundle. The entry's own stylesheet exists only when a
   * component imports one, and is answered empty otherwise.
   */
  protected override async generateDevHead(): Promise<string> {
    const { browser, server, style } = this.options.entry;
    const base = BunDevServerProvider.BASE;
    const name = basename(browser ?? server).replace(/\.[cm]?[jt]sx?$/, "");
    return [
      ...(style
        ? [`<link rel="stylesheet" href="${base}${basename(style)}">`]
        : []),
      ...(style && basename(style) === `${name}.css`
        ? []
        : [`<link rel="stylesheet" href="${base}${name}.css">`]),
      `<script type="module" src="${base}${name}.js"></script>`,
    ].join("\n");
  }

  // ---------------------------------------------------------------------------------------------------------------
  // The app
  // ---------------------------------------------------------------------------------------------------------------

  /**
   * Keep what the shell set apart from what a `.env` file did, which an edit
   * may change.
   */
  protected async snapshotEnv(): Promise<void> {
    const fromFiles = await this.fileEnv();
    this.baseEnv = { ...process.env };
    delete this.baseEnv.ALEPHA_BUN_BUNDLER;
    for (const [key, value] of Object.entries(fromFiles)) {
      if (this.baseEnv[key] === value) {
        delete this.baseEnv[key];
      }
      process.env[key] ??= value;
    }
  }

  protected fileEnv(): Promise<Record<string, string>> {
    return this.envUtils.parseEnv(this.options.root, [
      ".env",
      ".env.development",
    ]);
  }

  protected async childEnv(): Promise<Record<string, string | undefined>> {
    const env: Record<string, string | undefined> = {
      ...(await this.fileEnv()),
      ...this.baseEnv,
    };
    const generated = await this.envUtils.parseEnv(
      join(this.options.root, "node_modules", ".alepha"),
      [".env"],
    );
    for (const [key, value] of Object.entries(generated)) {
      env[key] ||= value;
    }
    return {
      ...env,
      NODE_ENV: "development",
      SERVER_PORT: String(this.port),
      ...(process.stdout.isTTY ? { FORCE_COLOR: "1" } : {}),
    };
  }

  protected async boot(): Promise<void> {
    await this.stopChild();
    await this.writeChildFiles();

    let output = "";
    let ready = false;
    const child = Bun.spawn(
      [
        process.execPath,
        "--no-env-file",
        "--preload",
        join(this.workDir, "preload.mjs"),
        join(this.workDir, "app.mjs"),
      ],
      {
        cwd: this.options.root,
        env: await this.childEnv(),
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        ipc: (message: { react?: boolean }) => {
          this.react = !!message.react;
          ready = true;
          resolveReady();
        },
      },
    );
    this.child = child;

    let resolveReady = () => {};
    const isReady = new Promise<void>((done) => {
      resolveReady = done;
      if (ready) {
        done();
      }
    });

    // Printed as it comes, and kept until the app is up: a boot that fails
    // explains itself there and nowhere else.
    const tee = async (
      from: ReadableStream<Uint8Array>,
      to: NodeJS.WriteStream,
    ) => {
      const decoder = new TextDecoder();
      for await (const chunk of from) {
        to.write(chunk);
        if (!ready) {
          output = (output + decoder.decode(chunk, { stream: true })).slice(
            -16_000,
          );
        }
      }
    };
    const printed = Promise.all([
      tee(child.stdout, process.stdout),
      tee(child.stderr, process.stderr),
    ]);

    const exited = async () => {
      const code = await child.exited;
      await printed;
      if (!ready) {
        throw new AlephaError(
          `The app exited with code ${code} before it was ready.\n\n${Bun.stripANSI(output).trim()}`,
        );
      }
      if (this.child === child) {
        this.child = undefined;
        this.failure = new AlephaError(`The app exited with code ${code}.`);
        this.log.error(this.failure.message);
      }
    };
    await Promise.race([isReady, exited()]);
  }

  protected async stopChild(): Promise<void> {
    const { child } = this;
    this.child = undefined;
    if (!child || child.exitCode !== null) {
      return;
    }
    child.kill("SIGTERM");
    const late = setTimeout(() => child.kill("SIGKILL"), 5000);
    await child.exited;
    clearTimeout(late);
  }

  /**
   * The two modules the app's process runs: what comes before the app, and the
   * app.
   */
  protected async writeChildFiles(): Promise<void> {
    const { root, entry, shell, define } = this.options;
    const publicDir = this.bundler.publicDir(root);
    const globals = {
      ...(this.devMeta ? this.metaResolver.define(this.devMeta) : {}),
      ...this.viteUtils.dialectsDefine(this.dbOptions),
      ...define,
    };
    const manifest = {
      devHead: await this.generateDevHead(),
      favicon: publicDir && (await this.detectFavicon(publicDir)),
      shell,
    };

    await this.fs.writeFile(
      join(this.workDir, "preload.mjs"),
      `${this.runtimePlugin.source(BunDevServerProvider.BASE)}
${Object.entries(globals)
  .map(([name, value]) => `globalThis[${JSON.stringify(name)}] = ${value};`)
  .join("\n")}

// The app believes it listens on the dev port, so the URLs it builds are the
// ones a browser opens, while the dev server holds that port in front of it.
const serve = Bun.serve;
Bun.serve = (options) => {
  if (Number(options.port) !== ${this.port}) return serve(options);
  const server = serve({ ...options, port: ${this.innerPort}, hostname: "127.0.0.1" });
  Object.defineProperty(server, "port", { value: ${this.port} });
  Object.defineProperty(server, "hostname", { value: options.hostname || "localhost" });
  return server;
};

// The dev server is gone: so is this.
process.on("disconnect", () => process.kill(process.pid, "SIGTERM"));
`,
    );
    await this.fs.writeFile(
      join(this.workDir, "app.mjs"),
      `import ${JSON.stringify(resolve(root, entry.server))};
import { AlephaInspector } from ${JSON.stringify(Bun.resolveSync("alepha/inspector", root))};

const app = globalThis.__alepha;
if (!app) throw new Error("No Alepha app after loading ${entry.server}: call run(alepha) in it.");
app.set("alepha.react.ssr.manifest", ${JSON.stringify(manifest)});
// Ahead of the start, which run() left to a timer.
app.with(AlephaInspector);

const poll = setInterval(() => {
  if (!app.isReady()) return;
  clearInterval(poll);
  let react = true;
  try { app.inject("alepha.react.ReactServerProvider"); } catch { react = false; }
  process.send({ react });
}, 5);
`,
    );
  }

  // ---------------------------------------------------------------------------------------------------------------
  // The port
  // ---------------------------------------------------------------------------------------------------------------

  protected listenFront(): void {
    try {
      this.front = Bun.serve<DevSocketData>({
        port: this.port,
        hostname: this.host(),
        // A stream the app leaves silent is the app's business.
        idleTimeout: 0,
        fetch: (request, server) => this.answer(request, server),
        websocket: {
          idleTimeout: 0,
          open: (socket) => socket.data.open(socket),
          message: (socket, message) => {
            socket.data.upstream.send(message);
          },
          close: (socket, code, reason) => {
            this.closeSocket(socket.data.upstream, code, reason);
          },
        },
      });
    } catch (err) {
      if ((err as { code?: string })?.code === "EADDRINUSE") {
        throw new AlephaError(
          `Port ${this.port} is already in use, so the dev server cannot start. ` +
            "Stop whatever holds it, or move this app: dev.port in alepha.config.ts, or SERVER_PORT.",
          { cause: err },
        );
      }
      throw err;
    }
  }

  protected async answer(
    request: Request,
    server: Bun.Server<DevSocketData>,
  ): Promise<Response | undefined> {
    const url = new URL(request.url);
    const base = BunDevServerProvider.BASE;

    if (url.pathname.startsWith(base)) {
      await this.work;
      const file = Bun.file(
        join(this.clientDir, basename(decodeURIComponent(url.pathname))),
      );
      const headers = { "cache-control": "no-store" };
      if (await file.exists()) {
        return new Response(file, { headers });
      }
      return url.pathname.endsWith(".css")
        ? new Response("", {
            headers: { ...headers, "content-type": "text/css" },
          })
        : new Response("Not found", { status: 404, headers });
    }

    const file = await this.publicFile(url.pathname);
    if (file) {
      return new Response(file, { headers: { "cache-control": "no-store" } });
    }

    await this.fresh();
    if (this.failure) {
      return new Response(
        `Dev server has no app to answer: the last build failed.\n\n${this.failure.message}`,
        { status: 500, headers: { "content-type": "text/plain" } },
      );
    }
    if (url.pathname === "/__alepha/ready") {
      return new Response("ok");
    }
    if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
      return await this.proxySocket(request, url, server);
    }
    return await this.proxy(request, url);
  }

  protected async publicFile(
    pathname: string,
  ): Promise<Bun.BunFile | undefined> {
    const dir = this.bundler.publicDir(this.options.root);
    if (!dir || pathname === "/") {
      return undefined;
    }
    let path: string;
    try {
      path = normalize(join(dir, decodeURIComponent(pathname)));
    } catch {
      return undefined;
    }
    const file = Bun.file(path);
    return path.startsWith(dir + sep) && (await file.exists())
      ? file
      : undefined;
  }

  protected async proxy(request: Request, url: URL): Promise<Response> {
    try {
      return await fetch(
        `http://127.0.0.1:${this.innerPort}${url.pathname}${url.search}`,
        {
          method: request.method,
          headers: request.headers,
          body: request.body,
          redirect: "manual",
          // As the app sent it, still compressed.
          decompress: false,
          signal: request.signal,
          timeout: false,
        } as BunFetchRequestInit,
      );
    } catch (error) {
      return new Response(
        `The app did not answer: ${error instanceof Error ? error.message : String(error)}`,
        { status: 502, headers: { "content-type": "text/plain" } },
      );
    }
  }

  /**
   * Open the app's socket first: what it refuses is refused here too.
   */
  protected async proxySocket(
    request: Request,
    url: URL,
    server: Bun.Server<DevSocketData>,
  ): Promise<Response | undefined> {
    const headers = Object.fromEntries(
      [...request.headers].filter(
        ([name]) =>
          !/^(connection|upgrade|sec-websocket-(key|version|extensions|protocol))$/.test(
            name,
          ),
      ),
    );
    const protocols = request.headers
      .get("sec-websocket-protocol")
      ?.split(",")
      .map((it) => it.trim());
    const upstream = new WebSocket(
      `ws://127.0.0.1:${this.innerPort}${url.pathname}${url.search}`,
      { headers, ...(protocols ? { protocols } : {}) } as never,
    );
    upstream.binaryType = "arraybuffer";

    // What the app says before the browser's own socket is open.
    const early: Array<string | ArrayBuffer> = [];
    let socket: Bun.ServerWebSocket<DevSocketData> | undefined;
    upstream.onmessage = ({ data }) => {
      if (socket) {
        socket.send(data);
      } else {
        early.push(data);
      }
    };
    const opened = await new Promise<boolean>((done) => {
      upstream.onopen = () => done(true);
      upstream.onerror = () => done(false);
      upstream.onclose = () => done(false);
    });
    if (!opened) {
      return new Response("The app refused the WebSocket", { status: 502 });
    }
    upstream.onclose = ({ code, reason }) => {
      this.closeSocket(socket, code, reason);
    };
    const upgraded = server.upgrade(request, {
      headers: upstream.protocol
        ? { "sec-websocket-protocol": upstream.protocol }
        : undefined,
      data: {
        upstream,
        open: (it) => {
          socket = it;
          for (const message of early) {
            it.send(message);
          }
        },
      },
    });
    if (!upgraded) {
      upstream.close();
      return new Response("Not a WebSocket request", { status: 400 });
    }
    return undefined;
  }

  /**
   * Pass a close on. Only some codes may be sent: 1005 and 1006 mean that none
   * was received.
   */
  protected closeSocket(
    socket: { close: (code?: number, reason?: string) => void } | undefined,
    code: number,
    reason: string,
  ): void {
    if (code === 1000 || (code >= 3000 && code <= 4999)) {
      socket?.close(code, reason);
    } else {
      socket?.close();
    }
  }
}

/**
 * What the front holds for one proxied WebSocket.
 */
interface DevSocketData {
  upstream: WebSocket;
  open: (socket: Bun.ServerWebSocket<DevSocketData>) => void;
}
