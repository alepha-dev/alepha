import { $inject, AlephaError } from "alepha";
import { AssetWalker } from "alepha/cli";
import { $logger } from "alepha/logger";
import { FileSystemProvider } from "alepha/system";

import {
  type CloudflareAssetEntry,
  CloudflareAssetManifest,
} from "./CloudflareAssetManifest.ts";
import type {
  CloudflareDeployAssets,
  CloudflareDeployPlan,
  CloudflareQueueConsumerSettings,
} from "./CloudflareDeployClient.ts";
import type { CloudflareProvisionClient } from "./CloudflareProvisionClient.ts";
import {
  DurableObjectLifecycle,
  type DurableObjectLifecycleConfig,
} from "./DurableObjectLifecycle.ts";

/**
 * The slice of a generated `wrangler.jsonc` a deploy reads back.
 *
 * Loosely typed on purpose: the file is written by `BuildCloudflareTask`, which
 * owns its shape, and pinning a second definition here is how the two come to
 * disagree about a field one of them emits.
 */
export interface WranglerConfig extends DurableObjectLifecycleConfig {
  main?: string;
  /**
   * Module rules, as `BuildCloudflareTask` writes them.
   *
   * ⚠️ Under `no_bundle` these globs ARE the upload set, scoped to the workerd
   * slice. {@link WranglerBundleAssembler.modules} applies them by hand,
   * because on this path nothing else does.
   */
  rules?: Array<{ type?: string; globs?: string[] }>;
  /**
   * wrangler's key: `false` keeps the modules' source maps out of the upload.
   */
  upload_source_maps?: boolean;
  compatibility_date?: string;
  compatibility_flags?: string[];
  workers_dev?: boolean;
  /**
   * Accepted as `false` only: the deploy turns preview URLs off itself.
   */
  preview_urls?: boolean;
  vars?: Record<string, unknown>;
  triggers?: { crons?: string[] };
  routes?: Array<{ pattern?: string; custom_domain?: boolean }>;
  /**
   * `directory` and `binding` are wrangler's own; every other key is asset
   * behaviour and travels to the API. See {@link WranglerBundleAssembler.assets}.
   */
  assets?: { directory?: string; binding?: string } & Record<string, unknown>;
  d1_databases?: Array<{ binding: string; database_id: string }>;
  r2_buckets?: Array<{ binding: string; bucket_name: string }>;
  kv_namespaces?: Array<{ binding: string; id: string }>;
  ai?: { binding: string };
  send_email?: Array<{
    name: string;
    destination_address?: string;
    allowed_destination_addresses?: string[];
    allowed_sender_addresses?: string[];
  }>;
  queues?: {
    producers?: Array<{ binding: string; queue: string }>;
    /**
     * wrangler's consumer keys, which are not the API's. See
     * {@link WranglerBundleAssembler.queueConsumers}.
     */
    consumers?: Array<{
      queue: string;
      dead_letter_queue?: string;
      max_retries?: number;
      max_batch_size?: number;
      /**
       * Seconds.
       */
      max_batch_timeout?: number;
      max_concurrency?: number;
      retry_delay?: number;
    }>;
  };
  analytics_engine_datasets?: Array<{ binding: string; dataset: string }>;
  /**
   * Worker-to-worker bindings, as `BuildCloudflareTask.enhanceServices` writes
   * them from `cloudflare({ services })`.
   */
  services?: Array<{
    binding: string;
    service: string;
    environment?: string;
    entrypoint?: string;
  }>;
  /**
   * The Postgres path's binding, as `BuildCloudflareTask.enhanceHyperdrive`
   * writes it.
   */
  hyperdrive?: Array<{ binding: string; id: string }>;
  /**
   * Cloudflare Artifacts namespaces, in wrangler's shape.
   */
  artifacts?: Array<{ binding: string; namespace: string }>;
  migrations?: Array<Record<string, unknown>>;
  observability?: Record<string, unknown>;
  placement?: Record<string, unknown>;
  limits?: Record<string, unknown>;
}

/**
 * Pure `wrangler.jsonc` bundle, module, source-map, asset, binding, domain,
 * and queue-consumer assembly for Cloudflare Worker API uploads (#Q5475).
 *
 * Workerd-safe: reads files only through `FileSystemProvider` and uses web
 * standard `CompressionStream` / `TextEncoder` / `TextDecoder`.
 */
export class WranglerBundleAssembler {
  /**
   * Cloudflare's caps on one source map: 15 MiB gzipped, 60 MiB as sent.
   */
  public static readonly SOURCE_MAP_MAX_GZIPPED_BYTES = 15 * 1024 * 1024;
  public static readonly SOURCE_MAP_MAX_BYTES = 60 * 1024 * 1024;

  /**
   * Every top-level key of a generated `wrangler.jsonc` this upload knows
   * what to do with.
   *
   * ⚠️ **The contract with `build.cloudflare.config`.** That object is spread
   * into the config wholesale, and `wrangler deploy` honoured any key in it.
   * The API upload maps a fixed list, so a key outside it (`vectorize`,
   * `browser`, `tail_consumers`, ...) would ship a Worker without it behind a
   * green deploy. Refused by name instead, by {@link refuseUnsupported}.
   *
   * The first five are wrangler's own and need no API counterpart: `name` is
   * the script name the deploy already passes, the module rules are applied by
   * {@link modules}.
   */
  public static readonly SUPPORTED_CONFIG_KEYS: ReadonlySet<string> = new Set([
    "$schema",
    "name",
    "main",
    "rules",
    "no_bundle",
    "compatibility_date",
    "compatibility_flags",
    "workers_dev",
    "vars",
    "triggers",
    "routes",
    "assets",
    "observability",
    "placement",
    "limits",
    "d1_databases",
    "r2_buckets",
    "kv_namespaces",
    "queues",
    "analytics_engine_datasets",
    "send_email",
    "ai",
    "services",
    "hyperdrive",
    "artifacts",
    "durable_objects",
    "migrations",
    "exports",
    // Read by `sourceMaps`: absent or `true` uploads them, `false` opts out.
    "upload_source_maps",
    // Only `false`, which is what every deploy sets already: see
    // `refuseUnsupported` (#Q4338).
    "preview_urls",
  ]);

  /**
   * How long {@link modules} and {@link sourceMaps} may work between two
   * timer yields (#Q6490): well under the 200 ms `loop.blocked` rule.
   */
  protected static readonly YIELD_AFTER_MS = 25;

  /**
   * Modules they go through between two timer yields at most, for a clock
   * that does not move during synchronous work (workerd).
   */
  protected static readonly YIELD_EVERY = 200;

  protected readonly log = $logger();
  protected readonly fs = $inject(FileSystemProvider);
  protected readonly assetManifest = $inject(CloudflareAssetManifest);
  protected readonly walker = $inject(AssetWalker);
  protected readonly durableObjectLifecycle = $inject(DurableObjectLifecycle);

  /**
   * Normalize a module path from `wrangler.jsonc` (`./main.cloudflare.js` ->
   * `main.cloudflare.js`) so it matches directory listing part names.
   */
  public moduleName(path: string): string {
    return path.replace(/^\.?\//, "");
  }

  /**
   * `dist/public`, as the manifest a deploy is negotiated with plus a reader.
   */
  public async assets(
    distDir: string,
    config: WranglerConfig,
    injectedAssets?: CloudflareDeployAssets,
  ): Promise<CloudflareDeployAssets | undefined> {
    if (!config.assets) {
      return undefined;
    }
    if (injectedAssets) {
      return {
        ...injectedAssets,
        config: this.assetConfig(config, injectedAssets.config),
      };
    }
    const root = this.fs.join(distDir, "public");
    if (!(await this.fs.exists(root))) {
      return undefined;
    }

    const manifest: Record<string, CloudflareAssetEntry> = {};
    const paths = new Map<string, string>();
    const texts: Record<string, string> = {};
    for (const entry of await this.walker.walk(root)) {
      const path = this.fs.join(root, entry);
      const bytes = new Uint8Array(await this.fs.readFile(path));
      const key = this.assetManifest.key(entry);
      if (this.assetManifest.isConfigFile(key)) {
        const field = this.assetManifest.configField(key);
        if (field) {
          texts[field] = new TextDecoder().decode(bytes);
        }
        continue;
      }
      manifest[key] = {
        hash: await this.assetManifest.hash(bytes, entry),
        size: bytes.length,
      };
      paths.set(key, path);
    }

    if (paths.size === 0) {
      return undefined;
    }

    return {
      manifest,
      read: async (key) => {
        const path = paths.get(key);
        if (!path) {
          throw new AlephaError(
            `Cloudflare asked for the asset \`${key}\`, which is not one this deploy sent. Refusing to guess which file it meant.`,
          );
        }
        return new Uint8Array(await this.fs.readFile(path));
      },
      ...(this.assetConfig(config, texts)
        ? { config: this.assetConfig(config, texts) }
        : undefined),
    };
  }

  /**
   * The asset behaviour that travels to the API, stripping wrangler-local
   * `directory` and `binding` keys and merging `_headers` / `_redirects`.
   */
  public assetConfig(
    config: WranglerConfig,
    files: Record<string, unknown> = {},
  ): Record<string, unknown> | undefined {
    const assetConfig: Record<string, unknown> = { ...config.assets, ...files };
    delete assetConfig.directory;
    delete assetConfig.binding;
    return Object.keys(assetConfig).length > 0 ? assetConfig : undefined;
  }

  /**
   * Whether this entry is the Worker's own entry point.
   */
  public isMainModule(entry: string, config: WranglerConfig): boolean {
    return this.moduleName(config.main ?? "index.workerd.js") === entry;
  }

  /**
   * The `rules` globs the build wrote, or `undefined` when it wrote none.
   */
  public moduleGlobs(config: WranglerConfig): string[] | undefined {
    const globs = config.rules?.flatMap((rule) => rule.globs ?? []);
    return globs?.length ? globs : undefined;
  }

  /**
   * Whether one entry path is covered by the config's module globs.
   */
  public matchesModuleGlobs(
    entry: string,
    globs: string[] | undefined,
  ): boolean {
    if (!globs) {
      return true;
    }
    return globs.some((glob) => {
      if (!glob.includes("*")) {
        return entry === glob;
      }
      const parts = glob.split("*");
      if (parts.length !== 2) {
        return false;
      }
      const [prefix, suffix] = parts;
      return (
        entry.startsWith(prefix) &&
        entry.endsWith(suffix) &&
        // A `*` names files in ONE directory, never a subtree.
        !entry.slice(prefix.length).includes("/")
      );
    });
  }

  /**
   * The module set, from the config's own `rules` globs.
   */
  public async modules(
    distDir: string,
    config: WranglerConfig,
  ): Promise<Array<{ name: string; bytes: Uint8Array; type?: string }>> {
    const modules: Array<{ name: string; bytes: Uint8Array; type?: string }> =
      [];
    const entries = await this.fs.ls(distDir, { recursive: true });
    const globs = this.moduleGlobs(config);
    const breathe = this.breather();
    for (const entry of entries) {
      await breathe();
      if (!entry.endsWith(".js") && !entry.endsWith(".mjs")) continue;
      if (entry.startsWith("public/")) continue;
      if (
        !this.isMainModule(entry, config) &&
        !this.matchesModuleGlobs(entry, globs)
      ) {
        continue;
      }
      modules.push({
        name: entry,
        bytes: new Uint8Array(await this.fs.readFile(`${distDir}/${entry}`)),
      });
    }
    if (modules.length === 0) {
      throw new AlephaError(
        `No modules to upload under ${distDir}. The artifact carries no built server.`,
      );
    }
    return modules;
  }

  /**
   * The source map of each uploaded module, as wrangler uploads them by
   * default: `<module>.map` typed `application/source-map`.
   */
  public async sourceMaps(
    distDir: string,
    modules: Array<{ name: string; bytes: Uint8Array }>,
    config: WranglerConfig,
  ): Promise<Array<{ name: string; bytes: Uint8Array; type: string }>> {
    if (config.upload_source_maps === false) {
      return [];
    }
    const maps: Array<{ name: string; bytes: Uint8Array; type: string }> = [];
    const skipped: string[] = [];
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    const breathe = this.breather();
    for (const module of modules) {
      await breathe();
      const url = this.sourceMappingUrl(decoder.decode(module.bytes));
      if (!url || url.startsWith("data:")) {
        continue;
      }
      const dir = module.name.includes("/")
        ? module.name.slice(0, module.name.lastIndexOf("/") + 1)
        : "";
      const path = this.joinRelative(`${dir}${url}`);
      if (!path || !(await this.fs.exists(`${distDir}/${path}`))) {
        skipped.push(`${module.name} (no ${url})`);
        continue;
      }
      let map: { file?: string; sourceRoot?: string; sources?: string[] };
      try {
        map = JSON.parse(
          decoder.decode(await this.fs.readFile(`${distDir}/${path}`)),
        );
      } catch {
        skipped.push(`${module.name} (unreadable map)`);
        continue;
      }
      map.file = module.name;
      if (map.sourceRoot) {
        map.sourceRoot = this.stripRelativePrefix(map.sourceRoot);
      }
      map.sources = (map.sources ?? []).map((source) =>
        this.stripRelativePrefix(source),
      );
      const bytes = encoder.encode(JSON.stringify(map));
      if (
        bytes.byteLength > WranglerBundleAssembler.SOURCE_MAP_MAX_BYTES ||
        (await this.gzippedSize(bytes)) >
          WranglerBundleAssembler.SOURCE_MAP_MAX_GZIPPED_BYTES
      ) {
        skipped.push(`${module.name} (map over Cloudflare's size cap)`);
        continue;
      }
      maps.push({
        name: `${module.name}.map`,
        bytes,
        type: "application/source-map",
      });
    }
    if (skipped.length > 0) {
      if (config.upload_source_maps === true) {
        throw new AlephaError(
          `upload_source_maps is true, and ${skipped.length} module(s) have no usable source map: ${skipped.join(", ")}. Remove the key to upload without them.`,
        );
      }
      const shown = skipped.slice(0, 5).join(", ");
      const more = skipped.length > 5 ? ` and ${skipped.length - 5} more` : "";
      this.log.info(
        `Uploading ${skipped.length} module(s) without a source map: ${shown}${more}`,
      );
    }
    return maps;
  }

  /**
   * The generated config's bindings, as the API's own binding objects.
   */
  public bindings(config: WranglerConfig): Array<Record<string, unknown>> {
    const bindings = this.durableObjectLifecycle.bindings(config);
    for (const database of config.d1_databases ?? []) {
      bindings.push({
        type: "d1",
        name: database.binding,
        id: database.database_id,
      });
    }
    for (const bucket of config.r2_buckets ?? []) {
      bindings.push({
        type: "r2_bucket",
        name: bucket.binding,
        bucket_name: bucket.bucket_name,
      });
    }
    for (const namespace of config.kv_namespaces ?? []) {
      bindings.push({
        type: "kv_namespace",
        name: namespace.binding,
        namespace_id: namespace.id,
      });
    }
    for (const queue of config.queues?.producers ?? []) {
      bindings.push({
        type: "queue",
        name: queue.binding,
        queue_name: queue.queue,
      });
    }
    for (const dataset of config.analytics_engine_datasets ?? []) {
      bindings.push({
        type: "analytics_engine",
        name: dataset.binding,
        dataset: dataset.dataset,
      });
    }
    for (const service of config.services ?? []) {
      bindings.push({
        type: "service",
        name: service.binding,
        service: service.service,
        ...(service.environment ? { environment: service.environment } : {}),
        ...(service.entrypoint ? { entrypoint: service.entrypoint } : {}),
      });
    }
    for (const entry of config.hyperdrive ?? []) {
      bindings.push({
        type: "hyperdrive",
        name: entry.binding,
        id: entry.id,
      });
    }
    for (const entry of config.artifacts ?? []) {
      bindings.push({
        type: "artifacts",
        name: entry.binding,
        namespace: entry.namespace,
      });
    }
    for (const email of config.send_email ?? []) {
      bindings.push({ type: "send_email", ...email });
    }
    if (config.ai?.binding) {
      bindings.push({ type: "ai", name: config.ai.binding });
    }
    for (const [name, text] of Object.entries(config.vars ?? {})) {
      bindings.push({ type: "plain_text", name, text: String(text) });
    }
    if (config.assets?.binding) {
      bindings.push({ type: "assets", name: config.assets.binding });
    }
    return bindings;
  }

  /**
   * Refuse a config this upload would silently deploy less of.
   */
  public refuseUnsupported(config: WranglerConfig): void {
    const unknown = Object.keys(config).filter(
      (key) => !WranglerBundleAssembler.SUPPORTED_CONFIG_KEYS.has(key),
    );
    if (unknown.length > 0) {
      throw new AlephaError(
        `The deploy config carries ${unknown.map((key) => `\`${key}\``).join(", ")}, which the Cloudflare API upload does not send. Remove ${unknown.length === 1 ? "it" : "them"} from \`build.cloudflare.config\` rather than deploy a Worker without ${unknown.length === 1 ? "it" : "them"}.`,
      );
    }
    if (config.preview_urls !== undefined && config.preview_urls !== false) {
      throw new AlephaError(
        "The deploy config sets `preview_urls`, but the Cloudflare API upload turns preview URLs off on every deploy. Remove the key from `build.cloudflare.config`, or set it to `false`, which is what the deploy does already.",
      );
    }
    const routes = config.routes ?? [];
    const zoneRoutes = routes.filter((route) => !route.custom_domain);
    if (zoneRoutes.length > 0) {
      throw new AlephaError(
        `The deploy config routes ${zoneRoutes.map((route) => `\`${route.pattern}\``).join(", ")} without \`custom_domain\`. The API upload attaches custom domains only; use the environment's \`domain\` option instead.`,
      );
    }
  }

  /**
   * The deploy config's Custom Domains as the plan's: the first is the app's
   * `domain`, any after it an alias attached beside it (#Q3755).
   */
  public domainsOf(
    config: WranglerConfig,
  ): Pick<CloudflareDeployPlan, "domain" | "aliases"> {
    const [first, ...rest] = (config.routes ?? [])
      .filter((it) => it.custom_domain && it.pattern)
      .map((it) => ({ hostname: it.pattern as string }));
    if (!first) {
      return {};
    }
    return rest.length > 0
      ? { domain: first, aliases: rest }
      : { domain: first };
  }

  /**
   * The generated config's queue consumers, by queue id and in the API's
   * vocabulary.
   */
  public async queueConsumers(
    config: WranglerConfig,
    provisioner: Pick<CloudflareProvisionClient, "listQueues">,
  ): Promise<CloudflareDeployPlan["queueConsumers"]> {
    const consumers = config.queues?.consumers ?? [];
    if (consumers.length === 0) {
      return undefined;
    }

    const queues = await provisioner.listQueues();
    return consumers.map((consumer) => {
      const queue = queues.find((it) => it.queue_name === consumer.queue);
      if (!queue) {
        throw new AlephaError(
          `The deploy config consumes the queue \`${consumer.queue}\`, which this account does not have. Provisioning creates the job queue an app with AlephaApiJobsQueue produces to; any other queue a consumer names has to exist before the deploy.`,
        );
      }
      const settings: CloudflareQueueConsumerSettings = {
        batch_size: consumer.max_batch_size,
        max_retries: consumer.max_retries,
        max_wait_time_ms:
          consumer.max_batch_timeout === undefined
            ? undefined
            : consumer.max_batch_timeout * 1000,
        max_concurrency: consumer.max_concurrency,
        retry_delay: consumer.retry_delay,
      };
      return {
        queueId: queue.queue_id,
        deadLetterQueue: consumer.dead_letter_queue,
        settings: Object.fromEntries(
          Object.entries(settings).filter(([, value]) => value !== undefined),
        ),
      };
    });
  }

  protected sourceMappingUrl(code: string): string | undefined {
    const matches = [
      ...code.matchAll(/\/\/[#@] sourceMappingURL=([^\s'"]+)\s*$/gm),
    ];
    return matches.at(-1)?.[1];
  }

  protected joinRelative(path: string): string | undefined {
    const parts: string[] = [];
    for (const part of path.split("/")) {
      if (part === "" || part === ".") continue;
      if (part === "..") {
        if (parts.length === 0) return undefined;
        parts.pop();
        continue;
      }
      parts.push(part);
    }
    return parts.join("/");
  }

  protected stripRelativePrefix(path: string): string {
    let out = path;
    for (;;) {
      const next = out.replace(/^(\.\.?[\\/])+/, "");
      if (next === out) return out;
      out = next;
    }
  }

  /**
   * A function to await on each turn of a loop over files, which gives the
   * event loop a turn once enough time or enough files went by.
   *
   * ⚠️ A timer, not a resolved promise: Lore's deploy reads the build from a
   * filesystem in memory, whose every `await` is a microtask that lets no I/O
   * in. A site of 700 modules held the server 248 ms on a busy core (#Q6490).
   */
  protected breather(): () => Promise<void> {
    let yieldedAt = performance.now();
    let since = 0;
    return async () => {
      if (
        ++since < WranglerBundleAssembler.YIELD_EVERY &&
        performance.now() - yieldedAt < WranglerBundleAssembler.YIELD_AFTER_MS
      ) {
        return;
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      yieldedAt = performance.now();
      since = 0;
    };
  }

  protected async gzippedSize(bytes: Uint8Array): Promise<number> {
    const stream = new Blob([bytes as never])
      .stream()
      .pipeThrough(new CompressionStream("gzip"));
    return (await new Response(stream).arrayBuffer()).byteLength;
  }
}
