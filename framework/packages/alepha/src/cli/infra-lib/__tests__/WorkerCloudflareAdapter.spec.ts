import { Alepha, AlephaError } from "alepha";
import {
  FileSystemProvider,
  MemoryFileSystemProvider,
  MemoryShellProvider,
  ShellProvider,
} from "alepha/system";
import { describe, it } from "vitest";

import type { InfraContext } from "../adapters/InfraAdapter.ts";
import { WorkerCloudflareAdapter } from "../adapters/WorkerCloudflareAdapter.ts";
import type { CloudflareD1Import } from "../schemas/cloudflare.ts";
import { CloudflareProvisionClient } from "../services/CloudflareProvisionClient.ts";
import { NamingService } from "../services/NamingService.ts";
import { WranglerBundleAssembler } from "../services/WranglerBundleAssembler.ts";

/**
 * An account that refuses what Cloudflare refuses: deleting a Worker that
 * consumes a queue, or a queue that is consumed. Answered at the HTTP level,
 * so the client's own matching of a consumer by script is under test too.
 */
class ConsumedAccount extends CloudflareProvisionClient {
  public workers = ["w"];
  public queueNames = ["q", "q-dlq"];
  /**
   * Of the queue `q`, unless one names another.
   */
  public consumers: Array<{ id: string; script: string; queue?: string }> = [];
  public refuseUnbind = false;
  /**
   * A token without the Queues permission: no queue is listed.
   */
  public refuseList = false;
  /**
   * Whether the list of queues carries each one's consumers, as Cloudflare's
   * does, or only their count.
   */
  public embedConsumers = true;
  public consumerReads = 0;
  public listReads = 0;

  protected of(queueId: string) {
    return this.consumers
      .filter((it) => `id-${it.queue ?? "q"}` === queueId)
      .map((it) => ({ consumer_id: it.id, script: it.script }));
  }

  protected override async fetch<T>(
    path: string,
    options: { method?: string } = {},
  ): Promise<T> {
    const [kind, id, child, consumerId] = path
      .replace("/accounts/host-account/", "")
      .replace("workers/scripts", "scripts")
      .split("/");
    const answer = (value: unknown) => value as T;

    if (options.method !== "DELETE") {
      if (child === "consumers") {
        this.consumerReads++;
        return answer(this.of(id as string));
      }
      this.listReads++;
      if (this.refuseList) {
        throw new AlephaError("queues refused");
      }
      return answer(
        this.queueNames.map((name) => ({
          queue_id: `id-${name}`,
          queue_name: name,
          consumers: this.embedConsumers ? this.of(`id-${name}`) : [],
          consumers_total_count: this.of(`id-${name}`).length,
        })),
      );
    }
    if (child === "consumers") {
      if (this.refuseUnbind) {
        throw new AlephaError("unbind refused");
      }
      this.consumers = this.consumers.filter((it) => it.id !== consumerId);
    } else if (kind === "scripts") {
      if (this.consumers.some((it) => it.script === id)) {
        throw new AlephaError(
          "Cannot delete this Worker as it is a consumer for a Queue. [code: 10064]",
        );
      }
      this.workers = this.workers.filter((it) => it !== id);
    } else {
      if (this.of(id as string).length > 0) {
        throw new AlephaError("The queue still has a consumer.");
      }
      this.queueNames = this.queueNames.filter((it) => `id-${it}` !== id);
    }
    return answer(undefined);
  }
}

class ConsumedAdapter extends WorkerCloudflareAdapter {
  public readonly account = new ConsumedAccount({
    apiToken: "host-token",
    accountId: "host-account",
  });

  protected override provisioner() {
    return this.account;
  }
}

/**
 * The adapter that lets `orchestrator.up()` run inside a Worker.
 *
 * ⚠️ **The order is the whole of it.** A packed `wrangler.jsonc` carries no
 * `d1_databases`, no `r2_buckets` and no `vars`, deliberately (folio #F1209),
 * so provisioning has to run BEFORE the config is regenerated and the ids it
 * obtained are what the build reads. Uploading the packed config instead is the
 * implementation that looks right and produces a Worker with no database.
 */
describe("the worker-side Cloudflare adapter", () => {
  const setup = () => {
    const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } })
      .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
      .with({ provide: ShellProvider, use: MemoryShellProvider });

    return {
      alepha,
      fs: alepha.inject(MemoryFileSystemProvider),
      adapter: alepha.inject(WorkerCloudflareAdapter),
      naming: alepha.inject(NamingService),
    };
  };

  const context = (
    naming: NamingService,
    resources: Partial<InfraContext["resources"]> = {},
    name?: string,
  ): InfraContext<any> =>
    ({
      project: "my-app",
      env: "staging",
      options: name ? { name } : {},
      root: "/deploy",
      entry: { root: "/deploy", server: "" },
      naming: naming.forContext("my-app", "staging", name),
      resources: {
        hasDatabase: false,
        hasBucket: false,
        hasAnalytics: false,
        hasKV: false,
        hasQueue: false,
        hasCron: false,
        ...resources,
      },
    }) as InfraContext<any>;

  type Task = { name: string; handler: () => Promise<void> };

  /**
   * An array is steps run together, as the CLI's `Runner` and Lore's
   * `DeployRunner.runner` both treat it.
   */
  const run = Object.assign(
    async (task: Task | Task[]) => {
      await Promise.all(
        (Array.isArray(task) ? task : [task]).map((it) => it.handler()),
      );
    },
    { end: () => {} },
  ) as never;

  /**
   * A runner that keeps the step NAMES, because in a Lore deploy each one is a
   * line in the log the user reads (`DeployRunner.runner`). A fact that has to
   * reach them is a step name, so a test about what they are told asserts on
   * these.
   */
  const namingRun = () => {
    const steps: string[] = [];
    const method = Object.assign(
      async (task: Task | Task[]) => {
        const tasks = Array.isArray(task) ? task : [task];
        steps.push(...tasks.map((it) => it.name));
        await Promise.all(tasks.map((it) => it.handler()));
      },
      { end: () => {} },
    ) as never;
    return { run: method, steps };
  };

  const credential = { apiToken: "host-token", accountId: "host-account" };

  const recordingProvisioner = (failing: string[] = []) => {
    const calls: string[] = [];
    const remove = (kind: string) => async (name: string) => {
      calls.push(`${kind}:${name}`);
      if (failing.includes(name)) {
        throw new AlephaError(`${name} could not be deleted`);
      }
    };
    return {
      calls,
      provisioner: {
        deleteWorker: remove("worker"),
        deleteQueue: remove("queue"),
        deleteKV: remove("kv"),
        // An account whose queues nothing consumes.
        listQueues: async () => [],
      },
    };
  };

  it("refuses to do anything without the host's credential", async ({
    expect,
  }) => {
    // ⚠️ There is deliberately no environment fallback:
    // `CLOUDFLARE_ACCOUNT_ID` inside Lore's Worker is Lore's OWN account, so a
    // fallback would create a user's database in the operator's and bill it to
    // them.
    const { adapter } = setup();

    await expect(adapter.authenticate()).rejects.toThrow(
      /has no Cloudflare credential/,
    );
  });

  it("provisions what the app binds, and nothing it does not", async ({
    expect,
  }) => {
    const { adapter, naming } = setup();
    const calls: string[] = [];
    const provisioner = {
      ensureD1: async (name: string, options?: { locationHint?: string }) => {
        calls.push(`d1:${name}:${options?.locationHint}`);
        return { uuid: "db-uuid", name };
      },
      ensureR2: async (name: string, options?: { locationHint?: string }) => {
        calls.push(`r2:${name}:${options?.locationHint}`);
      },
      ensureKV: async (title: string) => {
        calls.push(`kv:${title}`);
        return { id: "kv-id", title };
      },
      ensureQueue: async (name: string) => {
        calls.push(`queue:${name}`);
        return { queue_id: "q", queue_name: name };
      },
    };
    Object.assign(adapter as unknown as Record<string, unknown>, {
      credential,
      provisioner: () => provisioner,
    });

    await adapter.provision(
      context(naming, { hasDatabase: true, hasQueue: true }),
      run,
    );

    // A bucket and a namespace the app does not bind are not created: an
    // empty R2 bucket in somebody's account is a bill and a surprise.
    // D1 is placed in `weur`, as the CLI places it: without a hint Cloudflare
    // picks the region nearest this Worker's colo (#Q2954).
    expect(calls).toEqual([
      "d1:my-app-staging:weur",
      "queue:my-app-staging",
      // The dead-letter queue is a real queue, and a consumer naming one
      // Cloudflare does not have is refused at bind time.
      "queue:my-app-staging-dlq",
    ]);
  });

  it("names the D1 migration that failed, through its own transport (#Q6434)", async ({
    expect,
  }) => {
    /**
     * The real client, Cloudflare's answers aside: the import starts, then
     * its first poll says it failed.
     */
    class RefusingClient extends CloudflareProvisionClient {
      public override async resolveD1Id() {
        return "db-uuid";
      }
      public override async d1Query() {
        return [];
      }
      protected override async importStep(
        _path: string,
        body: Record<string, unknown>,
      ): Promise<CloudflareD1Import> {
        return body.action === "poll"
          ? { status: "error", error: "table `activities` already exists" }
          : { status: "importing", at_bookmark: "b1" };
      }
    }
    const { adapter, fs, naming } = setup();
    await fs.writeFile(
      "/deploy/migrations/sqlite/0001_first/migration.sql",
      "CREATE TABLE activities (id integer);\n",
    );
    Object.assign(adapter as unknown as Record<string, unknown>, {
      credential,
      provisioner: () =>
        new RefusingClient({ apiToken: "t", accountId: "acct" }),
    });

    await expect(
      adapter.migrate(context(naming, { hasDatabase: true }), run),
    ).rejects.toThrow(
      "D1 could not apply '0001_first': table `activities` already exists.",
    );
  });

  it("names every resource after the environment's `name`, without the -<env> suffix", async ({
    expect,
  }) => {
    const { adapter, naming } = setup();
    const calls: string[] = [];
    const provisioner = {
      ensureD1: async (name: string) => {
        calls.push(`d1:${name}`);
        return { uuid: "db-uuid", name };
      },
      ensureR2: async (name: string) => {
        calls.push(`r2:${name}`);
      },
      ensureKV: async (title: string) => {
        calls.push(`kv:${title}`);
        return { id: "kv-id", title };
      },
      ensureQueue: async (name: string) => {
        calls.push(`queue:${name}`);
        return { queue_id: "q", queue_name: name };
      },
    };
    Object.assign(adapter as unknown as Record<string, unknown>, {
      credential,
      provisioner: () => provisioner,
    });

    const ctx = context(
      naming,
      { hasDatabase: true, hasBucket: true, hasKV: true, hasQueue: true },
      "shop",
    );
    await adapter.provision(ctx, run);

    expect(ctx.naming.worker()).toBe("shop");
    expect([...calls].sort()).toEqual([
      "d1:shop",
      "kv:shop",
      "queue:shop",
      "queue:shop-dlq",
      "r2:shop",
    ]);
  });

  it("creates the bucket in weur, as the database", async ({ expect }) => {
    const { adapter, naming } = setup();
    const hints: Record<string, string | undefined> = {};
    const provisioner = {
      ensureR2: async (name: string, options?: { locationHint?: string }) => {
        hints[name] = options?.locationHint;
      },
    };
    Object.assign(adapter as unknown as Record<string, unknown>, {
      credential,
      provisioner: () => provisioner,
    });

    await adapter.provision(context(naming, { hasBucket: true }), run);

    expect(hints).toEqual({ "my-app-staging": "weur" });
  });

  it("provisions every resource in one step, so the waits overlap", async ({
    expect,
  }) => {
    const { adapter, naming } = setup();
    let inFlight = 0;
    let peak = 0;
    const slow = async <T>(value: T): Promise<T> => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight--;
      return value;
    };
    Object.assign(adapter as unknown as Record<string, unknown>, {
      credential,
      provisioner: () => ({
        ensureD1: (name: string) => slow({ uuid: "db-uuid", name }),
        ensureR2: () => slow(undefined),
        ensureKV: (title: string) => slow({ id: "kv-id", title }),
        ensureQueue: (name: string) =>
          slow({ queue_id: "q", queue_name: name }),
      }),
    });
    const { run, steps } = namingRun();

    await adapter.provision(
      context(naming, {
        hasDatabase: true,
        hasBucket: true,
        hasKV: true,
        hasQueue: true,
      }),
      run,
    );

    // One line per resource, as before, and all of them waiting at once:
    // the database, the bucket, the namespace, the queue and its DLQ.
    expect(steps).toEqual([
      "provision d1 (my-app-staging)",
      "provision r2 (my-app-staging)",
      "provision kv (my-app-staging)",
      "provision queue (my-app-staging)",
    ]);
    expect(peak).toBe(5);
  });

  it("hands the build the ids it just provisioned, and only those", async ({
    expect,
  }) => {
    // The folio #F1209 order, asserted. `ctx.env` present means it is the
    // WHOLE environment, so a deploy cannot inherit Lore's own DATABASE_URL
    // for a database it never made.
    const { adapter, fs, naming } = setup();
    Object.assign(adapter as unknown as Record<string, unknown>, {
      credential,
      provisioner: () => ({
        ensureD1: async (name: string) => ({ uuid: "db-uuid", name }),
        ensureR2: async () => {},
      }),
    });
    // Complete, because the adapter PARSES rather than casts: a manifest that
    // is truncated or from a different tool has to be refused by name rather
    // than emit a Worker with no bindings and report success.
    await fs.writeFile(
      "/deploy/manifest.json",
      JSON.stringify({
        manifestVersion: 2,
        project: "my-app",
        runtimes: [{ runtime: "workerd", entry: "index.workerd.js" }],
        crons: [],
        secrets: [],
        variables: [],
        cloudflare: { websocketPaths: [] },
        resources: {
          hasDatabase: true,
          hasBucket: true,
          hasAnalytics: false,
          hasKV: false,
          hasQueue: false,
          hasCron: false,
          hasWebSocket: false,
        },
      }),
    );

    const ctx = context(naming, { hasDatabase: true, hasBucket: true });
    await adapter.provision(ctx, run);

    let seen: Record<string, string> | undefined;
    Object.assign(adapter as unknown as Record<string, unknown>, {
      buildTask: {
        run: async (built: { env: Record<string, string> }) => {
          seen = built.env;
        },
      },
    });
    await adapter.build(ctx, run);

    expect(seen).toEqual({
      DATABASE_URL: "d1://my-app-staging:db-uuid",
      R2_BUCKET_NAME: "my-app-staging",
    });
  });

  it("adds the copy's own TRACING_SAMPLE_RATIO to that environment, and no other secret", async ({
    expect,
  }) => {
    // Without it a copy could never opt into Cloudflare traces: the config is
    // regenerated here, and the build's own environment is not (#Q3227).
    const { adapter, fs } = setup();
    adapter.withSecrets({ TRACING_SAMPLE_RATIO: "0.5", API_TOKEN: "secret" });
    await fs.writeFile(
      "/deploy/manifest.json",
      JSON.stringify({
        manifestVersion: 2,
        project: "my-app",
        runtimes: [{ runtime: "workerd", entry: "index.workerd.js" }],
        crons: [],
        secrets: [],
        variables: [],
        cloudflare: { websocketPaths: [] },
        resources: {
          hasDatabase: false,
          hasBucket: false,
          hasAnalytics: false,
          hasKV: false,
          hasQueue: false,
          hasCron: false,
          hasWebSocket: false,
        },
      }),
    );

    let seen: Record<string, string> | undefined;
    Object.assign(adapter as unknown as Record<string, unknown>, {
      buildTask: {
        run: async (built: { env: Record<string, string> }) => {
          seen = built.env;
        },
      },
    });
    await adapter.build(context(setup().naming), run);

    expect(seen).toEqual({ TRACING_SAMPLE_RATIO: "0.5" });
  });

  it("says where to run inspect and teardown instead of half-answering", async ({
    expect,
  }) => {
    // A `plan` that reported an empty environment as empty would be worse than
    // one that refused: both look like "nothing is deployed".
    const { adapter } = setup();

    await expect(adapter.inspect()).rejects.toThrow(/does not inspect/);
    // ⚠️ It tears down only what a deploy RECORDED, through `teardownRecorded`.
    // The adapter interface's own `teardown` derives every name from the
    // context, and on a lent host that is the delete this class refuses.
    await expect(adapter.teardown()).rejects.toThrow(
      /only what a deploy recorded/,
    );
  });
  /**
   * ⚠️ The entry is the ONE name that has to agree across two spellings.
   *
   * `BuildCloudflareTask` writes `main: "./main.cloudflare.js"`, and
   * `modules()` names every uploaded part from a directory listing, so the
   * parts carry no `./`. Cloudflare does not validate the mismatch: it
   * answers `Uncaught SyntaxError: Invalid or unexpected token at
   * worker.js:1:2`, naming a file nobody wrote. This test uses the config the
   * build really writes rather than a pre-normalised one, which is why the
   * bug survived a green `CloudflareDeployClient` spec.
   */
  const deployable = async (fs: MemoryFileSystemProvider, main: string) => {
    await fs.writeFile(
      "/deploy/wrangler.jsonc",
      JSON.stringify({
        name: "my-app",
        main,
        compatibility_date: "2025-11-17",
        // The globs the build really writes: scoped to the workerd slice, so a
        // multi-slice artifact does not upload its node chunks.
        rules: [
          {
            type: "ESModule",
            globs: ["index.workerd.js", "server/workerd/*.js"],
          },
        ],
      }),
    );
    await fs.writeFile("/deploy/main.cloudflare.js", "export default {};");
    await fs.writeFile("/deploy/index.workerd.js", "export const a = 1;");
  };

  const recordingDeployer = (
    adapter: WorkerCloudflareAdapter,
    answer: Record<string, unknown> = {},
    subdomain: string | null = "acme",
  ) => {
    const calls: Array<Record<string, any>> = [];
    Object.assign(adapter as unknown as Record<string, unknown>, {
      deployer: () => ({
        deploy: async (plan: Record<string, any>) => {
          calls.push(plan);
          return { versionId: "v1", ...answer };
        },
        getSubdomain: async () => subdomain ?? undefined,
      }),
    });
    return calls;
  };

  it("uploads the entry under the name the modules actually carry", async ({
    expect,
  }) => {
    const { adapter, fs, naming } = setup();
    adapter.use(credential);
    await deployable(fs, "./main.cloudflare.js");
    const calls = recordingDeployer(adapter);

    await adapter.deploy(context(naming), run);

    const plan = calls[0]!;
    expect(plan.mainModule).toBe("main.cloudflare.js");
    // The invariant, rather than the string: the entry must name an uploaded
    // part, whatever either side spells it.
    expect(plan.modules.map((it: { name: string }) => it.name)).toContain(
      plan.mainModule,
    );
  });

  /**
   * ⚠️ The Worker deploy path applies the module globs ITSELF.
   *
   * On the CLI path wrangler reads `rules` and decides the upload. Here the
   * modules are listed off a directory and posted directly, so nothing else
   * would apply them  -  and a `--runtime node,workerd` artifact carries
   * `server/node/` and `index.node.js` beside the workerd ones. Uploading
   * those is a Worker twice the size it needs, or a Node chunk importing a
   * node builtin and a deploy refused at validation.
   */
  it("uploads no node slice from a multi-slice artifact", async ({
    expect,
  }) => {
    const { adapter, fs, naming } = setup();
    adapter.use(credential);
    await deployable(fs, "./main.cloudflare.js");
    // The other half of the same artifact.
    await fs.writeFile("/deploy/index.node.js", "export const node = 1;");
    await fs.writeFile("/deploy/server/node/chunk.js", "export const n = 1;");
    await fs.writeFile(
      "/deploy/server/workerd/chunk.js",
      "export const w = 1;",
    );
    const calls = recordingDeployer(adapter);

    await adapter.deploy(context(naming), run);

    const names = (calls[0]!.modules ?? []).map(
      (it: { name: string }) => it.name,
    );
    expect(names).toContain("main.cloudflare.js");
    expect(names).toContain("index.workerd.js");
    expect(names).toContain("server/workerd/chunk.js");
    // Asserted by absence, because the failure mode is an EXTRA module.
    expect(names).not.toContain("index.node.js");
    expect(names).not.toContain("server/node/chunk.js");
  });

  it("treats a module glob it cannot read as a miss, never as a match", ({
    expect,
  }) => {
    const assembler = Alepha.create().inject(WranglerBundleAssembler);

    // The two shapes the build writes.
    const written = ["index.workerd.js", "server/workerd/*.js"];
    expect(assembler.matchesModuleGlobs("index.workerd.js", written)).toBe(
      true,
    );
    expect(assembler.matchesModuleGlobs("server/workerd/a.js", written)).toBe(
      true,
    );
    expect(assembler.matchesModuleGlobs("server/node/a.js", written)).toBe(
      false,
    );
    // A hand-written rule with more than one `*`: read as a prefix and a
    // suffix it would match the Node entry and drop every workerd chunk.
    expect(assembler.matchesModuleGlobs("index.node.js", ["**/*.js"])).toBe(
      false,
    );
    expect(
      assembler.matchesModuleGlobs("server/workerd/a.js", ["**/*.js"]),
    ).toBe(false);
    expect(
      assembler.matchesModuleGlobs("server/node/xa.js", ["server/*/x*.js"]),
    ).toBe(false);
  });

  /**
   * An artifact from a build that predates scoped rules carries none. Uploading
   * everything is what that build meant, and it was right for a single-slice
   * artifact, so an absent list must not read as "upload nothing".
   */
  it("uploads everything when the config carries no rules", async ({
    expect,
  }) => {
    const { adapter, fs, naming } = setup();
    adapter.use(credential);
    await fs.writeFile(
      "/deploy/wrangler.jsonc",
      JSON.stringify({
        name: "my-app",
        main: "./main.cloudflare.js",
        compatibility_date: "2025-11-17",
      }),
    );
    await fs.writeFile("/deploy/main.cloudflare.js", "export default {};");
    await fs.writeFile("/deploy/index.js", "export const a = 1;");
    const calls = recordingDeployer(adapter);

    await adapter.deploy(context(naming), run);

    const names = (calls[0]!.modules ?? []).map(
      (it: { name: string }) => it.name,
    );
    expect(names).toContain("index.js");
  });

  it("refuses locally when the entry names no uploaded module", async ({
    expect,
  }) => {
    const { adapter, fs, naming } = setup();
    adapter.use(credential);
    await deployable(fs, "./nope.js");
    recordingDeployer(adapter);

    await expect(adapter.deploy(context(naming), run)).rejects.toThrow(
      /names `nope.js` as its entry/,
    );
  });

  /**
   * ⚠️ **The regression guard for a deploy that reports success and serves a
   * broken site.** `CloudflareDeployClient` has carried the whole asset
   * pipeline - the manifest, the hash-bucket batching, the completion jwt,
   * `keep_assets` - from the start, behind `plan.assets ? …`. This adapter
   * never set `plan.assets`, so the branch never ran and every deploy shipped
   * the Worker script alone.
   *
   * It does not look like a failure from outside, which is why it survived:
   * `/` still answers 200 because the asset store misses and the request falls
   * through to the Worker, which renders the page server-side. Only the hashed
   * assets 404, so the site is up, unstyled, with no client JavaScript - and
   * the deploy that did it took three seconds for seven hundred files.
   * Measured on `ui.alepha.dev`, 2026-09-08.
   */
  describe("the static assets", () => {
    const withAssets = async (fs: MemoryFileSystemProvider) => {
      await fs.writeFile(
        "/deploy/wrangler.jsonc",
        JSON.stringify({
          name: "my-app",
          main: "./main.cloudflare.js",
          compatibility_date: "2025-11-17",
          // The globs the build really writes: scoped to the workerd slice, so a
          // multi-slice artifact does not upload its node chunks.
          rules: [
            {
              type: "ESModule",
              globs: ["index.workerd.js", "server/workerd/*.js"],
            },
          ],
          assets: {
            directory: "./public",
            binding: "ASSETS",
            not_found_handling: "404-page",
            run_worker_first: ["/api/*"],
          },
        }),
      );
      await fs.writeFile("/deploy/main.cloudflare.js", "export default {};");
      await fs.writeFile("/deploy/index.workerd.js", "export const a = 1;");
      await fs.writeFile("/deploy/public/asset.abc.css", "body{color:red}");
      await fs.writeFile("/deploy/public/nested/logo.svg", "<svg/>");
    };

    it("sends every file under public/, keyed by the path it is served at", async ({
      expect,
    }) => {
      const { adapter, fs, naming } = setup();
      adapter.use(credential);
      await withAssets(fs);
      const calls = recordingDeployer(adapter);

      await adapter.deploy(context(naming), run);

      const assets = calls[0]!.assets;
      // Keys are served paths with a leading slash, and a nested file keeps
      // its directories: `/nested/logo.svg` is where the browser asks for it.
      expect(Object.keys(assets.manifest).sort()).toEqual([
        "/asset.abc.css",
        "/nested/logo.svg",
      ]);
      // The manifest is a negotiation, so each entry carries the hash
      // Cloudflare compares against and the size it expects.
      expect(assets.manifest["/asset.abc.css"]).toEqual({
        hash: expect.stringMatching(/^[0-9a-f]{32}$/),
        size: 15,
      });
    });

    it("reads a file back by its manifest key, rather than holding the set", async ({
      expect,
    }) => {
      // ⚠️ `read` is a callback for a reason `CloudflareDeployAssets` states
      // itself: batching exists so the whole asset set is never resident, and
      // a map here would put it back.
      const { adapter, fs, naming } = setup();
      adapter.use(credential);
      await withAssets(fs);
      const calls = recordingDeployer(adapter);

      await adapter.deploy(context(naming), run);

      const bytes = await calls[0]!.assets.read("/nested/logo.svg");
      expect(new TextDecoder().decode(bytes)).toBe("<svg/>");
    });

    it("carries the app's own asset config, and not wrangler's local keys", async ({
      expect,
    }) => {
      // `directory` and `binding` are how wrangler finds the files on a disk
      // that the API never sees; `not_found_handling` and `run_worker_first`
      // are behaviour and have to reach Cloudflare, or every miss becomes a
      // soft 404 carrying the app's NotFound component under a 200.
      const { adapter, fs, naming } = setup();
      adapter.use(credential);
      await withAssets(fs);
      const calls = recordingDeployer(adapter);

      await adapter.deploy(context(naming), run);

      expect(calls[0]!.assets.config).toEqual({
        not_found_handling: "404-page",
        run_worker_first: ["/api/*"],
      });
    });

    it("binds ASSETS, so env.ASSETS.fetch() exists at runtime", async ({
      expect,
    }) => {
      // The binding is a separate fact from the upload: `not_found_handling`
      // governs `env.ASSETS.fetch()` from inside the Worker, and an app that
      // calls it against a missing binding throws at runtime rather than at
      // deploy time.
      const { adapter, fs, naming } = setup();
      adapter.use(credential);
      await withAssets(fs);
      const calls = recordingDeployer(adapter);

      await adapter.deploy(context(naming), run);

      expect(calls[0]!.bindings).toContainEqual({
        type: "assets",
        name: "ASSETS",
      });
    });

    it("binds SEND_EMAIL, so an app sending mail through Cloudflare still can", async ({
      expect,
    }) => {
      // `BuildCloudflareTask.enhanceEmail` writes the binding into
      // `wrangler.jsonc`, and wrangler would carry it. The API upload carries
      // only what `bindings()` lists, so without it every verification code
      // and notification fails at send time, behind a green deploy.
      const { adapter, fs, naming } = setup();
      adapter.use(credential);
      await fs.writeFile(
        "/deploy/wrangler.jsonc",
        JSON.stringify({
          name: "my-app",
          main: "./main.cloudflare.js",
          compatibility_date: "2025-11-17",
          // The globs the build really writes: scoped to the workerd slice, so a
          // multi-slice artifact does not upload its node chunks.
          rules: [
            {
              type: "ESModule",
              globs: ["index.workerd.js", "server/workerd/*.js"],
            },
          ],
          send_email: [
            { name: "SEND_EMAIL" },
            {
              name: "ALERTS",
              destination_address: "ops@example.com",
              allowed_sender_addresses: ["noreply@example.com"],
            },
          ],
        }),
      );
      await fs.writeFile("/deploy/main.cloudflare.js", "export default {};");
      await fs.writeFile("/deploy/index.workerd.js", "export const a = 1;");
      const calls = recordingDeployer(adapter);

      await adapter.deploy(context(naming), run);

      expect(calls[0]!.bindings).toContainEqual({
        type: "send_email",
        name: "SEND_EMAIL",
      });
      expect(calls[0]!.bindings).toContainEqual({
        type: "send_email",
        name: "ALERTS",
        destination_address: "ops@example.com",
        allowed_sender_addresses: ["noreply@example.com"],
      });
    });

    it("uploads the Workers AI binding a wrangler config declares (#Q2771)", async ({
      expect,
    }) => {
      // `BuildCloudflareTask.enhanceAi` writes it; the API upload carries
      // only what `bindings()` lists, so without it `env.AI` is undefined.
      const { adapter, fs, naming } = setup();
      adapter.use(credential);
      await fs.writeFile(
        "/deploy/wrangler.jsonc",
        JSON.stringify({
          name: "my-app",
          main: "./main.cloudflare.js",
          compatibility_date: "2025-11-17",
          // The globs the build really writes: scoped to the workerd slice, so a
          // multi-slice artifact does not upload its node chunks.
          rules: [
            {
              type: "ESModule",
              globs: ["index.workerd.js", "server/workerd/*.js"],
            },
          ],
          ai: { binding: "AI" },
        }),
      );
      await fs.writeFile("/deploy/main.cloudflare.js", "export default {};");
      await fs.writeFile("/deploy/index.workerd.js", "export const a = 1;");
      const calls = recordingDeployer(adapter);

      await adapter.deploy(context(naming), run);

      expect(calls[0]!.bindings).toContainEqual({ type: "ai", name: "AI" });
    });

    /**
     * ⚠️ **`_headers` uploaded as an asset is published and applies nothing.**
     * `https://alepha.dev/_headers` answered 200 with the file's own text from
     * 2026-09-08, while every rule in it was ignored: a chunk revalidated on
     * every load and the HTML carried no HSTS. wrangler leaves the three names
     * out of the upload and sends the two texts as `assets.config`; so must
     * this adapter (epic #E49).
     */
    it("sends _headers and _redirects as asset config, and none of the three config files as assets", async ({
      expect,
    }) => {
      const { adapter, fs, naming } = setup();
      adapter.use(credential);
      await withAssets(fs);
      await fs.writeFile(
        "/deploy/public/_headers",
        "/*\n  X-Content-Type-Options: nosniff\n",
      );
      await fs.writeFile("/deploy/public/_redirects", "/old /new 301\n");
      await fs.writeFile("/deploy/public/.assetsignore", "*.map\n");
      // Only at the root: a nested `_headers` is an ordinary file to wrangler.
      await fs.writeFile("/deploy/public/nested/_headers", "not config");
      const calls = recordingDeployer(adapter);

      await adapter.deploy(context(naming), run);

      const assets = calls[0]!.assets;
      expect(Object.keys(assets.manifest).sort()).toEqual([
        "/asset.abc.css",
        "/nested/_headers",
        "/nested/logo.svg",
      ]);
      expect(assets.config).toEqual({
        not_found_handling: "404-page",
        run_worker_first: ["/api/*"],
        _headers: "/*\n  X-Content-Type-Options: nosniff\n",
        _redirects: "/old /new 301\n",
      });
    });

    it("leaves out what alepha pack leaves out, so a laptop deploy uploads what a Lore deploy does (#Q3378)", async ({
      expect,
    }) => {
      const { adapter, fs, naming } = setup();
      adapter.use(credential);
      await withAssets(fs);
      await fs.writeFile("/deploy/public/asset.abc.css.map", "{}");
      await fs.writeFile("/deploy/public/.DS_Store", "x");
      await fs.writeFile("/deploy/public/nested/._logo.svg", "x");
      await fs.writeFile("/deploy/public/node_modules/x/index.js", "x");
      const calls = recordingDeployer(adapter);

      await adapter.deploy(context(naming), run);

      expect(Object.keys(calls[0]!.assets.manifest).sort()).toEqual([
        "/asset.abc.css",
        "/nested/logo.svg",
      ]);
    });

    it("merges the texts a runner supplies into the config, rather than replacing them", async ({
      expect,
    }) => {
      // ⚠️ The injected branch used to answer `{ ...injected, config:
      // assetConfig(config) }`, which overwrote whatever the runner had put in
      // `config`: `DeployRunner` would have caught `_headers` off the archive
      // and the upload would still have carried none.
      const { adapter, fs, naming } = setup();
      adapter.use(credential);
      await withAssets(fs);
      adapter.useAssets({
        manifest: { "/index.html": { hash: "a".repeat(32), size: 1 } },
        read: async () => new Uint8Array([1]),
        config: { _headers: "/*\n  X-Frame-Options: DENY\n" },
      });
      const calls = recordingDeployer(adapter);

      await adapter.deploy(context(naming), run);

      const assets = calls[0]!.assets;
      expect(Object.keys(assets.manifest)).toEqual(["/index.html"]);
      expect(assets.config).toEqual({
        not_found_handling: "404-page",
        run_worker_first: ["/api/*"],
        _headers: "/*\n  X-Frame-Options: DENY\n",
      });
    });

    it("sends no assets for an app that has none", async ({ expect }) => {
      // An API-only Worker has no `public/` and no `assets` block, and must
      // not open an upload session for an empty manifest.
      const { adapter, fs, naming } = setup();
      adapter.use(credential);
      await deployable(fs, "./main.cloudflare.js");
      const calls = recordingDeployer(adapter);

      await adapter.deploy(context(naming), run);

      expect(calls[0]!.assets).toBeUndefined();
    });
  });
  /**
   * ⚠️ **A queue provisioned, produced to, and consumed by nothing.**
   * `provision` made the job queue and its dead-letter queue, `bindings()`
   * gave the Worker a producer, and the consumer the build wrote into
   * `wrangler.jsonc` never left the file: the plan carried no
   * `queueConsumers`, so `CloudflareDeployClient` had nothing to bind. An app
   * deployed through Lore with `AlephaApiJobsQueue` would have pushed every
   * `$job` into a queue no Worker reads, and reported a green deploy.
   */
  describe("the queue consumers", () => {
    /**
     * Cloudflare's queues, with state: `provision` creates through
     * `ensureQueue` and `deploy` reads back through `listQueues`, so the id a
     * consumer is bound to is the one provisioning actually made.
     */
    const account = (
      existing: Array<{ queue_id: string; queue_name: string }> = [],
    ) => {
      const queues = [...existing];
      const lists: string[] = [];
      return {
        lists,
        ensureQueue: async (name: string) => {
          const found = queues.find((it) => it.queue_name === name);
          if (found) {
            return found;
          }
          const queue = { queue_id: `id-of-${name}`, queue_name: name };
          queues.push(queue);
          return queue;
        },
        listQueues: async () => {
          lists.push("listQueues");
          return [...queues];
        },
      };
    };

    const withConsumers = async (
      fs: MemoryFileSystemProvider,
      consumers: Array<Record<string, unknown>>,
    ) => {
      await deployable(fs, "./main.cloudflare.js");
      const config = JSON.parse(
        await fs.readTextFile("/deploy/wrangler.jsonc"),
      );
      config.queues = { consumers };
      await fs.writeFile("/deploy/wrangler.jsonc", JSON.stringify(config));
    };

    /**
     * The whole path, with the real build in the middle: what `deploy` reads
     * is what `BuildCloudflareTask` wrote, not a config shaped to suit the
     * adapter.
     */
    it("binds the job queue it provisioned, as the build declared it", async ({
      expect,
    }) => {
      const { adapter, fs, naming } = setup();
      adapter.use(credential);
      const cloudflare = account();
      Object.assign(adapter as unknown as Record<string, unknown>, {
        provisioner: () => cloudflare,
      });
      await fs.writeFile(
        "/deploy/manifest.json",
        JSON.stringify({
          manifestVersion: 2,
          project: "my-app",
          runtimes: [{ runtime: "workerd", entry: "index.workerd.js" }],
          crons: [],
          secrets: [],
          variables: [],
          cloudflare: { websocketPaths: [] },
          resources: {
            hasDatabase: false,
            hasBucket: false,
            hasAnalytics: false,
            hasKV: false,
            hasQueue: true,
            hasCron: false,
            hasWebSocket: false,
          },
        }),
      );
      const ctx = context(naming, { hasQueue: true });
      const calls = recordingDeployer(adapter);

      await adapter.provision(ctx, run);
      await adapter.build(ctx, run);
      await adapter.deploy(ctx, run);

      // `batch_size: 1` is the build's `max_batch_size: 1`, renamed: without
      // it Cloudflare holds a job until 10 have arrived or 5 seconds passed.
      expect(calls[0]!.queueConsumers).toEqual([
        {
          queueId: "id-of-my-app-staging",
          deadLetterQueue: "my-app-staging-dlq",
          settings: { batch_size: 1, max_retries: 3 },
        },
      ]);
    });

    /**
     * ⚠️ The two vocabularies differ in more than spelling. wrangler's
     * `max_batch_size` is the API's `batch_size`, and `max_batch_timeout` is
     * SECONDS where `max_wait_time_ms` is milliseconds: passed through
     * unconverted, a two-second window becomes two milliseconds.
     */
    it("sends wrangler's consumer settings in the API's names and units", async ({
      expect,
    }) => {
      const { adapter, fs, naming } = setup();
      adapter.use(credential);
      Object.assign(adapter as unknown as Record<string, unknown>, {
        provisioner: () =>
          account([{ queue_id: "q-jobs", queue_name: "jobs" }]),
      });
      await withConsumers(fs, [
        {
          queue: "jobs",
          dead_letter_queue: "jobs-dlq",
          max_retries: 3,
          max_batch_size: 1,
          max_batch_timeout: 2,
          max_concurrency: 4,
          retry_delay: 30,
        },
      ]);
      const calls = recordingDeployer(adapter);

      await adapter.deploy(context(naming), run);

      expect(calls[0]!.queueConsumers).toEqual([
        {
          queueId: "q-jobs",
          deadLetterQueue: "jobs-dlq",
          settings: {
            batch_size: 1,
            max_retries: 3,
            max_wait_time_ms: 2000,
            max_concurrency: 4,
            retry_delay: 30,
          },
        },
      ]);
    });

    /**
     * Refused before the upload, and never created here. `provision` makes
     * the queues Lore records for teardown; a queue made at deploy time would
     * be one no teardown knows about, on a host that was only LENT.
     */
    it("refuses by name a consumer whose queue the account does not have", async ({
      expect,
    }) => {
      const { adapter, fs, naming } = setup();
      adapter.use(credential);
      Object.assign(adapter as unknown as Record<string, unknown>, {
        provisioner: () => account(),
      });
      await withConsumers(fs, [{ queue: "jobs", max_retries: 3 }]);
      const calls = recordingDeployer(adapter);

      await expect(adapter.deploy(context(naming), run)).rejects.toThrow(
        /consumes the queue `jobs`/,
      );
      expect(calls).toHaveLength(0);
    });

    it("asks Cloudflare nothing about queues for an app that consumes none", async ({
      expect,
    }) => {
      const { adapter, fs, naming } = setup();
      adapter.use(credential);
      const cloudflare = account();
      Object.assign(adapter as unknown as Record<string, unknown>, {
        provisioner: () => cloudflare,
      });
      await deployable(fs, "./main.cloudflare.js");
      const calls = recordingDeployer(adapter);

      await adapter.deploy(context(naming), run);

      expect(cloudflare.lists).toEqual([]);
      expect(calls[0]!.queueConsumers).toBeUndefined();
    });
  });
  describe("what the copy's address implies", () => {
    /**
     * ⚠️ `CloudflareAdapter` has derived `PUBLIC_URL` from the configured
     * domain all along, and this adapter did not. Notification emails, OAuth
     * callbacks and the sitemap all read it, so the same app deployed from a
     * laptop and through Lore resolved absolute links differently, and neither
     * side said so.
     */
    it("derives PUBLIC_URL from the domain the copy deploys to", async ({
      expect,
    }) => {
      const { adapter, fs, naming } = setup();
      adapter.use(credential).withSecrets({ OTHER: "kept" });
      await deployable(fs, "./main.cloudflare.js");
      const calls = recordingDeployer(adapter);

      const ctx = context(naming);
      ctx.options.domain = "app.example.com";
      await adapter.deploy(ctx, run);

      expect(calls[0]!.secrets).toEqual({
        OTHER: "kept",
        PUBLIC_URL: "https://app.example.com",
      });
    });

    it("keeps an explicit PUBLIC_URL, for a copy behind a proxy", async ({
      expect,
    }) => {
      const { adapter, fs, naming } = setup();
      adapter
        .use(credential)
        .withSecrets({ PUBLIC_URL: "https://vanity.example" });
      await deployable(fs, "./main.cloudflare.js");
      const calls = recordingDeployer(adapter);

      const ctx = context(naming);
      ctx.options.domain = "app.example.com";
      await adapter.deploy(ctx, run);

      expect(calls[0]!.secrets.PUBLIC_URL).toBe("https://vanity.example");
    });

    it("adds nothing when the copy has no domain", async ({ expect }) => {
      const { adapter, fs, naming } = setup();
      adapter.use(credential).withSecrets({ OTHER: "kept" });
      await deployable(fs, "./main.cloudflare.js");
      const calls = recordingDeployer(adapter);

      await adapter.deploy(context(naming), run);

      expect(calls[0]!.secrets).toEqual({ OTHER: "kept" });
    });
  });
  /**
   * A deploy with no domain answers on `workers.dev`, and says where (#Q2132).
   *
   * `infraOptions.ts` has documented `domain` as "omit to use the adapter's
   * default `*.workers.dev` / preview URL" all along, and nothing implemented
   * it: `up` returned `undefined`, the orchestrator reported `urls: []`,
   * `DeployRegistry.succeeded` stored no url and skipped its own
   * `Deployed to ...` line. A user with no domain got a green deploy, a real
   * Worker, a real database, no link, and nothing saying why.
   */
  describe("the address a deploy answers on", () => {
    it("composes the workers.dev host when there is no domain", async ({
      expect,
    }) => {
      const { adapter, fs, naming } = setup();
      adapter.use(credential);
      await deployable(fs, "./main.cloudflare.js");
      recordingDeployer(adapter);

      const url = await adapter.deploy(context(naming), run);

      // `NamingService.forContext` already builds `<project>-<env>`, so the
      // script name needed no work - only the middle label was missing.
      expect(url).toBe("https://my-app-staging.acme.workers.dev");
    });

    it("keeps returning the custom domain when there is one", async ({
      expect,
    }) => {
      const { adapter, fs, naming } = setup();
      adapter.use(credential);
      await deployable(fs, "./main.cloudflare.js");
      recordingDeployer(adapter);

      const ctx = context(naming);
      ctx.options.domain = "api.example.com";
      const url = await adapter.deploy(ctx, run);

      // And the subdomain is never read: there is nothing to compose.
      expect(url).toBe("https://api.example.com");
    });

    it("succeeds with no url, and one line saying why, for an account with no subdomain", async ({
      expect,
    }) => {
      const { adapter, fs, naming } = setup();
      adapter.use(credential);
      await deployable(fs, "./main.cloudflare.js");
      recordingDeployer(adapter, {}, null);
      const { run: naming_run, steps } = namingRun();

      const url = await adapter.deploy(context(naming), naming_run);

      // ⚠️ The Worker and its database already exist by this point. A missing
      // workers.dev subdomain is a fact about the account, not a failure of
      // the deploy, so it must not turn a live Worker into a failed deploy.
      expect(url).toBeUndefined();
      expect(steps.join("\n")).toMatch(
        /No workers.dev address: this account has no workers.dev subdomain/,
      );
    });

    it("says why when setting the subdomain was refused", async ({
      expect,
    }) => {
      const { adapter, fs, naming } = setup();
      adapter.use(credential);
      await deployable(fs, "./main.cloudflare.js");
      recordingDeployer(adapter, {
        subdomainError: "Could not set the workers.dev subdomain for x (10007)",
      });
      const { run: naming_run, steps } = namingRun();

      const url = await adapter.deploy(context(naming), naming_run);

      expect(url).toBeUndefined();
      expect(steps.join("\n")).toContain(
        "No workers.dev address: Could not set",
      );
      // Nothing is composed from an account whose subdomain could not even be
      // enabled: the address would name a host that answers nothing.
      expect(steps.join("\n")).not.toContain("resolve workers.dev address");
    });
  });
  /**
   * ⚠️ A job queue comes with a dead-letter queue Lore makes beside it, so it
   * is one Lore has to record.
   *
   * `provision` ensures `<name>-dlq` because a consumer naming a dead-letter
   * queue Cloudflare does not have is refused at bind time. Until it was
   * recorded, every teardown of a copy with a job queue left it standing in the
   * host's account, with nothing on Lore's side that could name it again.
   */
  describe("the dead-letter queue", () => {
    it("is recorded beside the queue it serves", async ({ expect }) => {
      const { adapter, naming } = setup();
      adapter.use(credential);
      Object.assign(adapter as unknown as Record<string, unknown>, {
        provisioner: () => ({
          ensureQueue: async (name: string) => ({
            queue_id: "q",
            queue_name: name,
          }),
        }),
      });

      await adapter.provision(context(naming, { hasQueue: true }), run);

      expect(adapter.provisionedResources).toEqual({
        queue: "my-app-staging",
        dlq: "my-app-staging-dlq",
      });
    });

    it("is deleted after the queue it serves", async ({ expect }) => {
      const { adapter } = setup();
      adapter.use(credential);
      const { calls, provisioner } = recordingProvisioner();
      Object.assign(adapter as unknown as Record<string, unknown>, {
        provisioner: () => provisioner,
      });

      const result = await adapter.teardownRecorded({
        worker: "w",
        queue: "q",
        dlq: "q-dlq",
        kv: { name: "k", id: "kv-id" },
      });

      // The queue first: its consumer is what names the dead-letter queue, so
      // the referrer goes before what it refers to.
      expect(calls.filter((it) => it.startsWith("queue:"))).toEqual([
        "queue:q",
        "queue:q-dlq",
      ]);
      expect(result.removed).toEqual(["worker", "queue", "dlq", "kv"]);
    });

    it("is reported when it cannot be deleted, never thrown", async ({
      expect,
    }) => {
      const { adapter } = setup();
      adapter.use(credential);
      const { provisioner } = recordingProvisioner(["q-dlq"]);
      Object.assign(adapter as unknown as Record<string, unknown>, {
        provisioner: () => provisioner,
      });

      const result = await adapter.teardownRecorded({
        queue: "q",
        dlq: "q-dlq",
      });

      // Reported, so the caller strikes the queue from the record and keeps
      // the dead-letter queue for the retry to find.
      expect(result.removed).toEqual(["queue"]);
      expect(result.failed).toEqual([
        { resource: "dlq", message: "q-dlq could not be deleted" },
      ]);
    });

    it("is never derived from the queue's name", async ({ expect }) => {
      // ⚠️ The adapter deletes what the record names and nothing else. A record
      // written before the dead-letter queue was recorded is completed by
      // `TeardownService.read` in Lore, the one side that knows which deploys
      // wrote it.
      const { adapter } = setup();
      adapter.use(credential);
      const { calls, provisioner } = recordingProvisioner();
      Object.assign(adapter as unknown as Record<string, unknown>, {
        provisioner: () => provisioner,
      });

      await adapter.teardownRecorded({ queue: "q" });

      expect(calls).toEqual(["queue:q"]);
    });
  });

  /**
   * Cloudflare deletes neither a Worker that consumes a queue (10064) nor the
   * queue it consumes, so a teardown that does not unbind first never
   * converges.
   */
  describe("a Worker that consumes its queue", () => {
    const consumed = (consumers: ConsumedAccount["consumers"]) => {
      const { alepha } = setup();
      const adapter = alepha.inject(ConsumedAdapter).use(credential);
      adapter.account.consumers.push(...consumers);
      return { adapter, account: adapter.account };
    };
    const record = { worker: "w", queue: "q", dlq: "q-dlq" };

    it("is unbound first, so everything goes", async ({ expect }) => {
      const { adapter, account } = consumed([{ id: "c1", script: "w" }]);

      const result = await adapter.teardownRecorded(record);

      expect(result.failed).toEqual([]);
      expect(result.removed).toEqual(["worker", "queue", "dlq"]);
      expect(account.workers).toEqual([]);
      expect(account.queueNames).toEqual([]);
    });

    it("reads the account's queues once for the whole teardown (#Q6496)", async ({
      expect,
    }) => {
      const { adapter, account } = consumed([{ id: "c1", script: "w" }]);
      await adapter.teardownRecorded(record);
      expect(account.listReads).toBe(1);

      // A retry whose Worker already went has no consumer to unbind.
      const retry = consumed([]);
      await retry.adapter.teardownRecorded({ queue: "q", dlq: "q-dlq" });
      expect(retry.account.listReads).toBe(1);
    });

    it("keeps the queues recorded when they cannot be listed", async ({
      expect,
    }) => {
      const { adapter, account } = consumed([]);
      account.refuseList = true;

      expect(await adapter.teardownRecorded(record)).toEqual({
        removed: ["worker"],
        kept: [],
        failed: [
          { resource: "queue", message: "queues refused" },
          { resource: "dlq", message: "queues refused" },
        ],
      });
    });

    it("never loses another Worker's consumer", async ({ expect }) => {
      const { adapter, account } = consumed([{ id: "c2", script: "other" }]);

      const result = await adapter.teardownRecorded(record);

      expect(account.consumers).toEqual([{ id: "c2", script: "other" }]);
      expect(result.removed).toEqual(["worker", "dlq"]);
      expect(result.failed.map((it) => it.resource)).toEqual(["queue"]);
    });

    // The app's own consumer, the email events queue, or the job queue of
    // before a jurisdiction: none is in the record (#Q6485).
    it.for([true, false])(
      "is unbound from a queue the record does not name, which is kept (consumers listed: %s)",
      async (embedConsumers, { expect }) => {
        const { adapter, account } = consumed([
          { id: "c1", script: "w" },
          { id: "c2", script: "w", queue: "emails" },
          { id: "c3", script: "other", queue: "invoices" },
        ]);
        account.queueNames.push("emails", "invoices", "idle");
        account.embedConsumers = embedConsumers;

        const result = await adapter.teardownRecorded(record);

        expect(result.failed).toEqual([]);
        expect(result.removed).toEqual(["worker", "queue", "dlq"]);
        expect(account.workers).toEqual([]);
        expect(account.queueNames).toEqual(["emails", "invoices", "idle"]);
        expect(account.consumers.map((it) => it.id)).toEqual(["c3"]);
        // Only a queue whose listed consumers fall short of their count is
        // asked for them.
        expect(account.consumerReads).toBe(embedConsumers ? 0 : 3);
      },
    );

    it("is unbound when the record names no queue at all", async ({
      expect,
    }) => {
      const { adapter, account } = consumed([
        { id: "c1", script: "w", queue: "emails" },
      ]);
      account.queueNames.push("emails");

      const result = await adapter.teardownRecorded({ worker: "w" });

      expect(result).toMatchObject({ removed: ["worker"], failed: [] });
      expect(account.queueNames).toContain("emails");
    });

    it("goes without a word on the queues when it consumes none and the token may not list them", async ({
      expect,
    }) => {
      const { adapter, account } = consumed([]);
      account.refuseList = true;

      const result = await adapter.teardownRecorded({ worker: "w" });

      expect(result).toMatchObject({ removed: ["worker"], failed: [] });
    });

    it("says why the Worker stays when a queue off the record refuses to let it go", async ({
      expect,
    }) => {
      const { adapter, account } = consumed([
        { id: "c1", script: "w", queue: "emails" },
      ]);
      account.queueNames.push("emails");
      account.refuseUnbind = true;

      const result = await adapter.teardownRecorded({ worker: "w" });

      expect(result.failed).toEqual([
        { resource: "queue consumer", message: "emails: unbind refused" },
        { resource: "worker", message: expect.stringContaining("10064") },
      ]);
    });

    it("reports a refused unbind, and a retry removes what is left", async ({
      expect,
    }) => {
      const { adapter, account } = consumed([{ id: "c1", script: "w" }]);
      account.refuseUnbind = true;

      const first = await adapter.teardownRecorded(record);

      expect(first.removed).toEqual(["dlq"]);
      expect(first.failed.map((it) => it.resource)).toEqual([
        "queue consumer",
        "worker",
        "queue",
      ]);
      expect(first.failed[0].message).toContain("unbind refused");
      expect(first.failed[1].message).toContain("10064");

      account.refuseUnbind = false;
      const retry = await adapter.teardownRecorded({ worker: "w", queue: "q" });

      expect(retry.failed).toEqual([]);
      expect(retry.removed).toEqual(["worker", "queue"]);
      expect(account.workers).toEqual([]);
      expect(account.queueNames).toEqual([]);
    });
  });

  /**
   * A person waits on every call (#Q6496), so what does not depend on each
   * other runs together, and the answer reads the same as one by one.
   */
  describe("the deletes that run together", () => {
    /**
     * A Cloudflare whose deletes finish in the reverse of the order they are
     * reported in, but for those in `refused`, which throw.
     */
    const slowAccount = (refused: string[] = []) => {
      const events: string[] = [];
      const remove = (kind: string, ms: number) => async (id: string) => {
        const name = kind === "queue" ? id : kind;
        events.push(`${name} starts`);
        await new Promise((resolve) => setTimeout(resolve, ms));
        events.push(`${name} ends`);
        if (refused.includes(name)) {
          throw new AlephaError(`${name} refused`);
        }
      };
      const { adapter } = setup();
      adapter.use(credential);
      Object.assign(adapter as unknown as Record<string, unknown>, {
        provisioner: () => ({
          listQueues: async () => [],
          deleteWorker: remove("worker", 5),
          deleteQueue: remove("queue", 40),
          deleteHyperdrive: remove("hyperdrive", 5),
          deleteKV: remove("kv", 20),
          deleteR2: remove("r2", 40),
          deleteD1: remove("d1", 5),
        }),
      });
      return { adapter, events };
    };
    const record = {
      worker: "w",
      queue: "queue",
      dlq: "dlq",
      kv: { name: "k", id: "kv-id" },
      hyperdrive: { name: "h", id: "hd-id" },
      r2: "bucket",
      d1: { name: "d", id: "d1-id" },
    };

    it("keep the Worker first, the queue before its dead-letter queue and the stores last", async ({
      expect,
    }) => {
      const { adapter, events } = slowAccount();

      const result = await adapter.teardownRecorded(record, {
        purgeStores: true,
      });

      const at = (event: string) => events.indexOf(event);
      expect(events.slice(0, 2)).toEqual(["worker starts", "worker ends"]);
      // All three wait at once, in whichever order they were sent.
      expect(events.slice(2, 5).sort()).toEqual([
        "hyperdrive starts",
        "kv starts",
        "queue starts",
      ]);
      expect(at("dlq starts")).toBeGreaterThan(at("queue ends"));
      expect(events.slice(-5)).toEqual([
        "dlq ends",
        "r2 starts",
        "d1 starts",
        "d1 ends",
        "r2 ends",
      ]);
      expect(result).toEqual({
        removed: ["worker", "queue", "dlq", "kv", "hyperdrive", "r2", "d1"],
        kept: [],
        failed: [],
      });
    });

    it("report each refusal in the same order, and stop nothing else", async ({
      expect,
    }) => {
      const one = slowAccount(["kv"]);
      expect(
        await one.adapter.teardownRecorded(record, { purgeStores: true }),
      ).toEqual({
        removed: ["worker", "queue", "dlq", "hyperdrive", "r2", "d1"],
        kept: [],
        failed: [{ resource: "kv", message: "kv refused" }],
      });

      const several = slowAccount(["queue", "hyperdrive", "r2", "d1"]);
      expect(
        await several.adapter.teardownRecorded(record, { purgeStores: true }),
      ).toEqual({
        removed: ["worker", "dlq", "kv"],
        kept: [],
        failed: ["queue", "hyperdrive", "r2", "d1"].map((resource) => ({
          resource,
          message: `${resource} refused`,
        })),
      });
    });
  });

  /**
   * ⚠️ The namespace has no delete of its own and no name to record: the
   * forced Worker delete is what takes it. Unless the result says so, the
   * caller can never strike it, and a copy whose teardown left nothing would
   * read as still holding something.
   */
  describe("the Durable Object namespace", () => {
    it("is reported gone with the Worker that holds it", async ({ expect }) => {
      const { adapter } = setup();
      adapter.use(credential);
      const { calls, provisioner } = recordingProvisioner();
      Object.assign(adapter as unknown as Record<string, unknown>, {
        provisioner: () => provisioner,
      });

      const result = await adapter.teardownRecorded({
        worker: "w",
        durableObjects: true,
      });

      expect(calls).toEqual(["worker:w"]);
      expect(result.removed).toEqual(["worker", "durableObjects"]);
    });

    it("stays recorded while its Worker does", async ({ expect }) => {
      const { adapter } = setup();
      adapter.use(credential);
      const { provisioner } = recordingProvisioner(["w"]);
      Object.assign(adapter as unknown as Record<string, unknown>, {
        provisioner: () => provisioner,
      });

      const result = await adapter.teardownRecorded({
        worker: "w",
        durableObjects: true,
      });

      // The Worker still stands, so its namespace does too, and the retry
      // that removes one has to find both named.
      expect(result.removed).toEqual([]);
      expect(result.failed.map((it) => it.resource)).toEqual(["worker"]);
    });

    it("is reported gone for a record whose Worker already went", async ({
      expect,
    }) => {
      // Every deploy records the Worker beside the flag, so a record holding
      // the flag alone is one an earlier teardown struck the Worker from.
      const { adapter } = setup();
      adapter.use(credential);
      const { calls, provisioner } = recordingProvisioner();
      Object.assign(adapter as unknown as Record<string, unknown>, {
        provisioner: () => provisioner,
      });

      const result = await adapter.teardownRecorded({ durableObjects: true });

      expect(calls).toEqual([]);
      expect(result.removed).toEqual(["durableObjects"]);
    });
  });

  /**
   * #Q2615: the API upload sends what the build emits, and refuses what it
   * cannot send. `wrangler deploy` honoured every key of `wrangler.jsonc`,
   * including whatever `build.cloudflare.config` spread into it, so a key this
   * upload dropped would deploy a Worker without it behind a green deploy.
   */
  describe("binding parity with wrangler", () => {
    const deployConfig = async (
      fs: MemoryFileSystemProvider,
      extra: Record<string, unknown>,
    ) => {
      await fs.writeFile(
        "/deploy/wrangler.jsonc",
        JSON.stringify({
          name: "my-app",
          main: "./main.cloudflare.js",
          compatibility_date: "2025-11-17",
          compatibility_flags: ["nodejs_compat"],
          no_bundle: true,
          rules: [
            {
              type: "ESModule",
              globs: ["index.workerd.js", "server/workerd/*.js"],
            },
          ],
          ...extra,
        }),
      );
      await fs.writeFile("/deploy/main.cloudflare.js", "export default {};");
      await fs.writeFile("/deploy/index.workerd.js", "export const a = 1;");
    };

    it("binds the services cloudflare({ services }) declares", async ({
      expect,
    }) => {
      const { adapter, fs, naming } = setup();
      adapter.use(credential);
      await deployConfig(fs, {
        services: [
          { binding: "ACME", service: "acme-staging" },
          { binding: "AUTH", service: "auth", entrypoint: "Sessions" },
        ],
      });
      const calls = recordingDeployer(adapter);

      await adapter.deploy(context(naming), run);

      expect(calls[0]!.bindings).toContainEqual({
        type: "service",
        name: "ACME",
        service: "acme-staging",
      });
      expect(calls[0]!.bindings).toContainEqual({
        type: "service",
        name: "AUTH",
        service: "auth",
        entrypoint: "Sessions",
      });
    });

    it("binds the Hyperdrive config the Postgres path names", async ({
      expect,
    }) => {
      const { adapter, fs, naming } = setup();
      adapter.use(credential);
      await deployConfig(fs, {
        hyperdrive: [{ binding: "HYPERDRIVE", id: "hd-123" }],
        vars: { DATABASE_URL: "hyperdrive://HYPERDRIVE" },
      });
      const calls = recordingDeployer(adapter);

      await adapter.deploy(context(naming), run);

      expect(calls[0]!.bindings).toContainEqual({
        type: "hyperdrive",
        name: "HYPERDRIVE",
        id: "hd-123",
      });
      expect(calls[0]!.bindings).toContainEqual({
        type: "plain_text",
        name: "DATABASE_URL",
        text: "hyperdrive://HYPERDRIVE",
      });
    });

    it("binds the Artifacts namespace a config declares, in the API's names", async ({
      expect,
    }) => {
      const { adapter, fs, naming } = setup();
      adapter.use(credential);
      await deployConfig(fs, {
        artifacts: [{ binding: "ARTIFACTS", namespace: "lore" }],
      });
      const calls = recordingDeployer(adapter);

      await adapter.deploy(context(naming), run);

      expect(calls[0]!.bindings).toContainEqual({
        type: "artifacts",
        name: "ARTIFACTS",
        namespace: "lore",
      });
    });

    it("refuses a key it cannot send, by name, before uploading anything", async ({
      expect,
    }) => {
      const { adapter, fs, naming } = setup();
      adapter.use(credential);
      await deployConfig(fs, {
        browser: { binding: "BROWSER" },
        tail_consumers: [{ service: "logs" }],
      });
      const calls = recordingDeployer(adapter);

      await expect(adapter.deploy(context(naming), run)).rejects.toThrow(
        /`browser`, `tail_consumers`.*build\.cloudflare\.config/,
      );
      expect(calls).toHaveLength(0);
    });

    it("accepts preview_urls: false, which every deploy sets already (#Q4338)", async ({
      expect,
    }) => {
      const { adapter, fs, naming } = setup();
      adapter.use(credential);
      await deployConfig(fs, { preview_urls: false });
      const calls = recordingDeployer(adapter);

      await adapter.deploy(context(naming), run);

      expect(calls).toHaveLength(1);
    });

    it("refuses preview_urls: true, saying previews are turned off by the deploy", async ({
      expect,
    }) => {
      const { adapter, fs, naming } = setup();
      adapter.use(credential);
      await deployConfig(fs, { preview_urls: true });
      const calls = recordingDeployer(adapter);

      await expect(adapter.deploy(context(naming), run)).rejects.toThrow(
        /turns preview URLs off on every deploy/,
      );
      expect(calls).toHaveLength(0);
    });

    it("refuses a zone route, which only wrangler could attach", async ({
      expect,
    }) => {
      const { adapter, fs, naming } = setup();
      adapter.use(credential);
      await deployConfig(fs, {
        routes: [{ pattern: "example.com/api/*", zone_name: "example.com" }],
      });
      const calls = recordingDeployer(adapter);

      await expect(adapter.deploy(context(naming), run)).rejects.toThrow(
        /`example\.com\/api\/\*` without `custom_domain`/,
      );
      expect(calls).toHaveLength(0);
    });

    it("deploys the config the docs site and apps/ui build, asset behaviour included", async ({
      expect,
    }) => {
      // `build.cloudflare.config` of both apps, merged the way
      // `BuildCloudflareTask` merges it, plus the keys the build adds itself.
      const { adapter, fs, naming } = setup();
      adapter.use(credential);
      await deployConfig(fs, {
        assets: {
          directory: "./public",
          binding: "ASSETS",
          run_worker_first: ["/api/*"],
          not_found_handling: "404-page",
        },
        observability: { enabled: true, head_sampling_rate: 1 },
        workers_dev: false,
        routes: [{ pattern: "alepha.dev", custom_domain: true }],
        vars: { NODE_ENV: "production" },
      });
      await fs.writeFile("/deploy/public/index.html", "<h1>hi</h1>");
      const calls = recordingDeployer(adapter);

      await adapter.deploy(context(naming), run);

      expect(calls[0]!.assets.config).toEqual({
        run_worker_first: ["/api/*"],
        not_found_handling: "404-page",
      });
      expect(calls[0]!.domain).toEqual({ hostname: "alepha.dev" });
      expect(calls[0]!.aliases).toBeUndefined();
      expect(calls[0]!.workersDev).toBe(false);
    });

    it("reads the first Custom Domain as the domain and the rest as aliases", async ({
      expect,
    }) => {
      // What `BuildCloudflareTask` writes for `aliases` (#Q3755).
      const { adapter, fs, naming } = setup();
      adapter.use(credential);
      await deployConfig(fs, {
        workers_dev: false,
        routes: [
          { pattern: "lore.alepha.app", custom_domain: true },
          { pattern: "lore.alepha.dev", custom_domain: true },
        ],
      });
      const calls = recordingDeployer(adapter);

      await adapter.deploy(context(naming), run);

      expect(calls[0]!.domain).toEqual({ hostname: "lore.alepha.app" });
      expect(calls[0]!.aliases).toEqual([{ hostname: "lore.alepha.dev" }]);
    });
  });
});
