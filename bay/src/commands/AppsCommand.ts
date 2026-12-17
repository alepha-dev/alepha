import {
  chmodSync,
  createWriteStream,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";

import { $inject, z } from "alepha";
import { $command, UsageError } from "alepha/command";

import { ControlClient } from "../control/ControlClient.ts";
import { BayOutput } from "../core/BayOutput.ts";
import { BayPaths } from "../core/BayPaths.ts";
import { userFlag } from "../helpers/flags.ts";

const keyArg = z.text({ title: "app", description: "<name>/<env>" });

interface AppStatus {
  key: string;
  domains: string[];
  release: string;
  runtime: string;
  image?: string;
  state: string;
  port: number;
  memoryBytes?: number;
  pidsLimit?: number;
  relaxed: string[];
  deployedAt?: string;
  lastRequestAt?: string;
  replicaCount?: number;
  replicas?: Array<{
    index: number;
    port: number;
    state: string;
    restarts: number;
  }>;
}

const mib = (bytes?: number) =>
  bytes ? `${Math.round(bytes / 1024 / 1024)}m` : "default";

/** `bay apps ...` and `bay runtimes ...`: the apps this machine runs, through the control socket. */
export class AppsCommand {
  protected readonly paths = $inject(BayPaths);
  protected readonly control = $inject(ControlClient);
  protected readonly out = $inject(BayOutput);

  protected call<T>(
    user: boolean | undefined,
    method: "GET" | "POST",
    path: string,
    body?: unknown,
  ): Promise<T> {
    return this.control.request<T>(
      this.paths.controlSocket(user),
      method,
      path,
      body,
      30 * 60_000,
    );
  }

  protected printStatus(apps: AppStatus[]): void {
    if (!apps.length) {
      this.out.line("no apps");
      return;
    }
    for (const a of apps) {
      this.out.line(
        `${a.key.padEnd(36)} ${a.state.padEnd(10)} ${a.release.padEnd(24)} ${a.domains[0] ?? ""}`,
      );
    }
  }

  public readonly list = $command({
    name: "list",
    description: "The apps this machine runs",
    flags: z.object({
      user: userFlag("The user-mode Bay, even as root"),
      json: z.boolean().optional(),
    }),
    handler: async ({ flags }) => {
      const { apps } = await this.call<{ apps: AppStatus[] }>(
        flags.user,
        "GET",
        "/v1/apps",
      );
      if (flags.json) this.out.json(apps);
      else this.printStatus(apps);
    },
  });

  public readonly status = $command({
    name: "status",
    description: "One app: its state, release, image and limits",
    args: keyArg,
    flags: z.object({
      user: userFlag("The user-mode Bay, even as root"),
      json: z.boolean().optional(),
    }),
    handler: async ({ args, flags }) => {
      const { apps } = await this.call<{ apps: AppStatus[] }>(
        flags.user,
        "POST",
        "/v1/apps/status",
        { key: args },
      );
      const a = apps[0]!;
      if (flags.json) {
        this.out.json(a);
        return;
      }
      this.out.line(`app       ${a.key}`);
      this.out.line(`state     ${a.state}`);
      this.out.line(`release   ${a.release}`);
      this.out.line(`runtime   ${a.runtime}${a.image ? ` (${a.image})` : ""}`);
      this.out.line(`domains   ${a.domains.join(", ")}`);
      this.out.line(`port      127.0.0.1:${a.port}`);
      if (a.replicaCount !== undefined) {
        const up = (a.replicas ?? []).filter((r) => r.state === "running");
        this.out.line(`replicas  ${up.length}/${a.replicaCount} running`);
        for (const r of a.replicas ?? [])
          this.out.line(
            `  #${r.index}  127.0.0.1:${r.port}  ${r.state}${r.restarts ? `, restarted ${r.restarts}x` : ""}`,
          );
      }
      this.out.line(
        `limits    memory ${mib(a.memoryBytes)}, pids ${a.pidsLimit ?? "default"}`,
      );
      this.out.line(
        `relaxed   ${a.relaxed.length ? a.relaxed.join(", ") : "nothing"}`,
      );
      this.out.line(`deployed  ${a.deployedAt ?? "-"}`);
      this.out.line(
        `last used ${a.lastRequestAt ?? "never, as far as the proxy has seen"}`,
      );
    },
  });

  public readonly deploy = $command({
    name: "deploy",
    description:
      "Deploy an `alepha pack` artifact (.tar.zst, or - for stdin), or a container image with --image",
    args: z
      .text({
        title: "artifact",
        description:
          "the .tar.zst `alepha pack` wrote, or - to read it from stdin",
      })
      .optional(),
    flags: z.object({
      user: userFlag("The user-mode Bay, even as root"),
      name: z
        .text({
          description:
            "The app's name, which keys its lock, backups and blue/green",
        })
        .optional(),
      env: z.text({ description: "The environment" }).default("production"),
      domain: z
        .array(z.text())
        .describe("A domain it answers on, canonical first (repeatable)")
        .optional(),
      runtime: z
        .enum(["node", "bun", "static"])
        .describe("The runtime slice to run")
        .optional(),
      image: z
        .text({
          description:
            "Deploy this image instead (ref@sha256:..., by digest only)",
        })
        .optional(),
      port: z
        .number()
        .int()
        .describe("An image app's port inside its image")
        .optional(),
      health: z
        .text({
          description: "An image app's path answering 2xx when it is ready",
        })
        .optional(),
      secretsFile: z
        .text({ description: "A file of KEY=VALUE lines merged into its .env" })
        .optional(),
      backupPolicy: z
        .text({
          description: "The backup policy the app declares, as JSON",
        })
        .optional(),
      replicas: z
        .number()
        .int()
        .min(1)
        .max(32)
        .describe("How many replicas it runs (1..32); kept until changed")
        .optional(),
      json: z.boolean().optional(),
    }),
    handler: async ({ args, flags }) => {
      const backupPolicy = flags.backupPolicy
        ? (JSON.parse(flags.backupPolicy) as Record<string, unknown>)
        : undefined;
      const secretsText = flags.secretsFile
        ? readFileSync(flags.secretsFile, "utf8")
        : undefined;
      let spooled: string | undefined;
      let body: Record<string, unknown>;
      if (flags.image) {
        if (args) throw new UsageError("give an artifact or --image, not both");
        if (!flags.name) throw new UsageError("an image deploy needs --name");
        body = {
          image: flags.image,
          port: flags.port,
          healthPath: flags.health,
          name: flags.name,
          env: flags.env,
          domains: flags.domain,
          secretsText,
          replicas: flags.replicas,
        };
      } else {
        if (!args)
          throw new UsageError(
            "give the artifact to deploy, - for stdin, or --image",
          );
        let artifact = resolve(args);
        if (args === "-") {
          // Spooled where Bay can read it, then removed whatever happens.
          const dir = mkdtempSync(join(tmpdir(), "bay-deploy-"));
          spooled = join(dir, "artifact.tar.zst");
          // Streamed: `Bun.write(path, Bun.stdin)` refuses a pipe, which is
          // what `ssh host 'bay apps deploy -' < app.tar.zst` hands over.
          await pipeline(process.stdin, createWriteStream(spooled));
          chmodSync(dir, 0o755);
          chmodSync(spooled, 0o644);
          artifact = spooled;
        }
        body = {
          artifact,
          name: flags.name,
          env: flags.env,
          domains: flags.domain,
          slice: flags.runtime,
          secretsText,
          backupPolicy,
          replicas: flags.replicas,
        };
      }
      let result: Record<string, any>;
      try {
        result = await this.call<Record<string, any>>(
          flags.user,
          "POST",
          "/v1/apps/deploy",
          body,
        );
      } finally {
        if (spooled) rmSync(dirname(spooled), { recursive: true, force: true });
      }
      if (flags.json) {
        this.out.json(result);
        return;
      }
      this.out.line(
        `deployed ${result.key}: release ${result.release}${result.previous ? ` (was ${result.previous})` : ""}`,
      );
      if (result.url) this.out.line(`serving ${result.url}`);
      if (result.image) this.out.line(`image ${result.image}`);
      if (result.healthCheck) this.out.line(`ready by ${result.healthCheck}`);
      if (result.warning) this.out.line(`warning: ${result.warning}`);
    },
  });

  protected verb(
    name: "start" | "stop" | "restart" | "remove",
    description: string,
  ) {
    return $command({
      name,
      description,
      args: keyArg,
      flags: z.object({ user: userFlag("The user-mode Bay, even as root") }),
      handler: async ({ args, flags }) => {
        await this.call(flags.user, "POST", `/v1/apps/${name}`, { key: args });
        this.out.line(
          `${args}: ${name === "remove" ? "removed (its data stays)" : `${name}${name.endsWith("p") ? "ped" : "ed"}`}`,
        );
      },
    });
  }

  public readonly start = this.verb("start", "Start a stopped app");
  public readonly stop = this.verb(
    "stop",
    "Stop an app, durably: it stays down across a reboot",
  );
  public readonly restart = this.verb(
    "restart",
    "Restart an app on its release, with no gap",
  );
  public readonly remove = this.verb(
    "remove",
    "Stop serving an app and forget it; its data, .env and releases stay",
  );

  public readonly logs = $command({
    name: "logs",
    description:
      "The tail of an app's output: every replica's, prefixed [#1], [#2] ...",
    args: keyArg,
    flags: z.object({
      user: userFlag("The user-mode Bay, even as root"),
      lines: z.number().int().min(1).max(5000).default(200),
      replica: z
        .text({ description: "One replica's index, or all (the default)" })
        .regex(/^(all|[1-9][0-9]?)$/)
        .optional(),
    }),
    handler: async ({ args, flags }) => {
      const { lines } = await this.call<{
        lines: Array<{ stream: string; text: string }>;
      }>(flags.user, "POST", "/v1/apps/logs", {
        key: args,
        lines: flags.lines,
        replica:
          !flags.replica || flags.replica === "all"
            ? "all"
            : Number(flags.replica),
      });
      for (const l of lines)
        this.out.line(l.stream === "stderr" ? `! ${l.text}` : l.text);
    },
  });

  public readonly scale = $command({
    name: "scale",
    description:
      "Run an app at N replicas, live: new ones join once ready, removed ones drain first",
    args: z.tuple([
      keyArg,
      z.number().int().min(1).max(32).meta({ title: "replicas" }),
    ]),
    flags: z.object({ user: userFlag("The user-mode Bay, even as root") }),
    handler: async ({ args, flags }) => {
      const result = await this.call<{
        key: string;
        from: number;
        to: number;
        applied: boolean;
      }>(flags.user, "POST", "/v1/apps/scale", {
        key: args[0],
        replicas: args[1],
      });
      this.out.line(
        result.applied
          ? `${result.key}: ${result.from} -> ${result.to} replicas`
          : `${result.key}: runs at ${result.to} replicas from its next start`,
      );
    },
  });

  public readonly env = $command({
    name: "env",
    description:
      "An app's own variables: list them, or --set KEY=VALUE / --unset KEY (restarts it)",
    args: keyArg,
    flags: z.object({
      user: userFlag("The user-mode Bay, even as root"),
      set: z.array(z.text()).describe("KEY=VALUE (repeatable)").optional(),
      unset: z.array(z.text()).describe("KEY (repeatable)").optional(),
      json: z.boolean().optional(),
      names: z
        .boolean()
        .describe("Only the names of its own variables, as JSON")
        .optional(),
    }),
    handler: async ({ args, flags }) => {
      if (flags.set?.length || flags.unset?.length) {
        const set: Record<string, string> = {};
        for (const pair of flags.set ?? []) {
          const eq = pair.indexOf("=");
          if (eq <= 0)
            throw new UsageError(`--set ${pair}: expected KEY=VALUE`);
          set[pair.slice(0, eq)] = pair.slice(eq + 1);
        }
        const { changed } = await this.call<{ changed: string[] }>(
          flags.user,
          "POST",
          "/v1/apps/env/set",
          {
            key: args,
            set,
            unset: flags.unset ?? [],
          },
        );
        this.out.line(
          changed.length
            ? `changed ${changed.join(", ")}; ${args} restarted`
            : "nothing changed",
        );
        return;
      }
      const env = await this.call<{
        values: Record<string, string>;
        owned: string[];
      }>(flags.user, "POST", "/v1/apps/env", { key: args });
      if (flags.names) {
        // Names only, never a value: what a deploy tool reports back.
        this.out.json({
          app: Object.keys(env.values)
            .filter((k) => !env.owned.includes(k))
            .sort(),
        });
        return;
      }
      if (flags.json) {
        this.out.json(env);
        return;
      }
      for (const [k, v] of Object.entries(env.values).sort(([a], [b]) =>
        a.localeCompare(b),
      ))
        this.out.line(`${k}=${v}`);
      this.out.line(`# Bay-owned: ${env.owned.join(", ")}`);
    },
  });

  public readonly secretReplace = $command({
    name: "replace",
    description:
      "Give an app a new APP_SECRET: every session and signed link it issued stops working",
    args: keyArg,
    flags: z.object({
      user: userFlag("The user-mode Bay, even as root"),
      valueFile: z
        .text({
          description: "Read the key from this file instead of minting one",
        })
        .optional(),
    }),
    handler: async ({ args, flags }) => {
      await this.call(flags.user, "POST", "/v1/apps/secret/replace", {
        key: args,
        value: flags.valueFile
          ? readFileSync(flags.valueFile, "utf8").trim()
          : undefined,
      });
      this.out.line(`${args} runs on a new APP_SECRET`);
    },
  });

  public readonly secret = $command({
    name: "secret",
    description: "An app's APP_SECRET",
    children: [this.secretReplace],
    handler: () => {},
  });

  public readonly harden = $command({
    name: "harden",
    description:
      "Set an app's memory and pids ceilings, and relax or enforce its hardening (restarts it)",
    args: keyArg,
    flags: z.object({
      user: userFlag("The user-mode Bay, even as root"),
      memory: z.text({ description: "768m, 2g, or default" }).optional(),
      pids: z
        .text({ description: "A count from 64 to 32768, or default" })
        .optional(),
      relax: z.array(z.enum(["writable-rootfs", "capabilities"])).optional(),
      enforce: z.array(z.enum(["writable-rootfs", "capabilities"])).optional(),
    }),
    handler: async ({ args, flags }) => {
      const r = await this.call<{
        memoryBytes?: number;
        pidsLimit?: number;
        relaxed: string[];
      }>(flags.user, "POST", "/v1/apps/harden", {
        key: args,
        memory: flags.memory,
        pids: flags.pids,
        relax: flags.relax,
        enforce: flags.enforce,
      });
      this.out.line(
        `${args}: memory ${mib(r.memoryBytes)}, pids ${r.pidsLimit ?? "default"}, relaxed ${r.relaxed.length ? r.relaxed.join(", ") : "nothing"}`,
      );
    },
  });

  public readonly backup = $command({
    name: "backup",
    description:
      "An app's backups: their state and policy; --now takes one, --list and --plan show them, --policy sets the operator layer",
    args: keyArg,
    flags: z.object({
      user: userFlag("The user-mode Bay, even as root"),
      json: z.boolean().optional(),
      now: z.boolean().describe("Take a backup now").optional(),
      tag: z
        .text({ description: "Tag the backup taken (kept past retention)" })
        .optional(),
      list: z.boolean().describe("Every backup in the target").optional(),
      plan: z
        .boolean()
        .describe("What retention keeps and deletes now, and why")
        .optional(),
      verify: z
        .boolean()
        .describe("Restore-test the newest backup, installing nothing")
        .optional(),
      policy: z
        .text({
          description:
            "The operator policy, as JSON (- for stdin), or `clear` to remove it",
        })
        .optional(),
    }),
    handler: async ({ args, flags }) => {
      const body = { key: args };
      const show = (value: unknown, text: () => void) =>
        flags.json ? this.out.json(value) : text();
      if (flags.policy !== undefined) {
        const raw =
          flags.policy === "-" ? await Bun.stdin.text() : flags.policy;
        const policy = raw.trim() === "clear" ? null : JSON.parse(raw);
        const line = await this.call<string>(
          flags.user,
          "POST",
          "/v1/apps/backup/policy",
          { ...body, policy },
        );
        this.out.line(line);
        return;
      }
      if (flags.now) {
        const r = await this.call<{
          key: string;
          files: string[];
          rawBytes: number;
          storedBytes: number;
          pruned: string[];
          pruneSuspended?: string;
        }>(flags.user, "POST", "/v1/apps/backup", { ...body, tag: flags.tag });
        show(r, () => {
          this.out.line(`backed up ${r.files.join(", ")} to ${r.key}`);
          this.out.line(
            `${r.rawBytes} bytes, ${r.storedBytes} stored; ${r.pruned.length} pruned`,
          );
          if (r.pruneSuspended)
            this.out.line(`pruning paused: ${r.pruneSuspended}`);
        });
        return;
      }
      if (flags.list) {
        const list = await this.call<
          Array<{ key: string; at: string; storedBytes: number; tag?: string }>
        >(flags.user, "POST", "/v1/apps/backup/list", body);
        show(list, () => {
          if (!list.length) this.out.line("no backups");
          for (const b of list)
            this.out.line(
              `${b.at}  ${String(b.storedBytes).padStart(12)}  ${b.tag ?? ""}`.trimEnd(),
            );
        });
        return;
      }
      if (flags.plan) {
        const plan = await this.call<{
          policy: string;
          prunes: boolean;
          backups: Array<{ at: string; keep: boolean; reasons: string[] }>;
        }>(flags.user, "POST", "/v1/apps/backup/plan", body);
        show(plan, () => {
          this.out.line(plan.policy);
          for (const b of plan.backups)
            this.out.line(
              `${b.keep ? "keep  " : "delete"} ${b.at}  ${b.reasons.join(", ")}`,
            );
        });
        return;
      }
      if (flags.verify) {
        const r = await this.call<{ key: string }>(
          flags.user,
          "POST",
          "/v1/apps/backup/verify",
          body,
        );
        this.out.line(`restore test passed on ${r.key}`);
        return;
      }
      const st = await this.call<Record<string, any>>(
        flags.user,
        "POST",
        "/v1/apps/backup/status",
        body,
      );
      show(st, () => {
        this.out.line(`app       ${st.app}`);
        this.out.line(
          `target    ${st.target.label ?? "-"} (${st.target.status})`,
        );
        this.out.line(`policy    ${st.policy}`);
        this.out.line(
          `last      ${st.last ? `${st.last.at} ${st.last.key}` : "never"}`,
        );
        if (st.last?.anomalies?.length)
          this.out.line(`anomalies ${st.last.anomalies.join("; ")}`);
        if (st.failure)
          this.out.line(
            `failing   ${st.failure.consecutive}x since ${st.failure.at}: ${st.failure.error}`,
          );
        if (st.restorePending)
          this.out.line(
            `HELD      restore pending since ${st.restorePending.since}: ${st.restorePending.reason}`,
          );
        if (st.catalog)
          this.out.line(
            `stored    ${st.catalog.count} backup(s), ${st.catalog.totalBytes} bytes`,
          );
        for (const n of st.notBackedUp) this.out.line(`not kept  ${n}`);
      });
    },
  });

  public readonly restore = $command({
    name: "restore",
    description:
      "Put a backup back in place of an app's databases (the newest, or --at/--key); --dry-run checks it and changes nothing",
    args: keyArg,
    flags: z.object({
      user: userFlag("The user-mode Bay, even as root"),
      json: z.boolean().optional(),
      dryRun: z.boolean().describe("Download and check it only").optional(),
      at: z
        .text({ description: "The newest backup at or before this time (ISO)" })
        .optional(),
      key: z.text({ description: "This backup, by key or folder" }).optional(),
      withKey: z
        .boolean()
        .describe(
          "Bring the backup's APP_SECRET too: every current session is signed out",
        )
        .optional(),
      reason: z.text({ description: "Why, for the record" }).optional(),
      dismiss: z
        .boolean()
        .describe(
          "Keep the database a pending restore was waiting on: backups and pruning resume",
        )
        .optional(),
    }),
    handler: async ({ args, flags }) => {
      const r = await this.call<Record<string, any>>(
        flags.user,
        "POST",
        "/v1/apps/restore",
        {
          key: args,
          dryRun: flags.dryRun,
          at: flags.at,
          backup: flags.key,
          withKey: flags.withKey,
          reason: flags.reason,
          dismiss: flags.dismiss,
        },
      );
      if (flags.json) {
        this.out.json(r);
        return;
      }
      if (flags.dismiss) {
        this.out.line(
          r.dismissed
            ? `${args} keeps its database; backups and pruning resume`
            : `${args} had no restore pending`,
        );
        return;
      }
      if (r.dryRun) {
        this.out.line(
          `${r.key} checks out (taken ${r.createdAt}); nothing was changed`,
        );
        for (const f of r.files)
          this.out.line(`  ${f.path}: ${f.integrity}, ${f.tables} tables`);
        this.out.line(`  APP_SECRET: ${r.appSecret}`);
        return;
      }
      this.out.line(`restored ${r.files.join(", ")} from ${r.key}`);
      if (r.preRestoreKey)
        this.out.line(
          `the database it replaced is backed up as ${r.preRestoreKey}`,
        );
      if (r.untouched?.length)
        this.out.line(`left as they were: ${r.untouched.join(", ")}`);
      this.out.line(
        `APP_SECRET: ${r.appSecret}${r.note ? ` (${r.note})` : ""}`,
      );
      if (r.warning) this.out.line(`warning: ${r.warning}`);
    },
  });

  public readonly storageMigrate = $command({
    name: "migrate",
    description:
      "Move an app's uploads from its storage/ folder to the storage bucket (apps:storage), then switch it over",
    args: keyArg,
    flags: z.object({
      user: userFlag("The user-mode Bay, even as root"),
      dryRun: z.boolean().describe("Count what would move").optional(),
    }),
    handler: async ({ args, flags }) => {
      const r = await this.call<Record<string, any>>(
        flags.user,
        "POST",
        "/v1/apps/storage/migrate",
        { key: args, dryRun: flags.dryRun },
      );
      if (r.dryRun) {
        this.out.line(
          `${r.files} file(s), ${r.bytes} bytes would move to ${r.to}`,
        );
        return;
      }
      this.out.line(`${r.files} file(s), ${r.bytes} bytes moved to ${r.to}`);
      this.out.line(r.kept);
    },
  });

  public readonly storage = $command({
    name: "storage",
    description: "An app's uploads",
    children: [this.storageMigrate],
    handler: () => {},
  });

  public readonly apps = $command({
    name: "apps",
    description: "The apps this machine runs (Linux)",
    children: [
      this.list,
      this.status,
      this.deploy,
      this.start,
      this.stop,
      this.restart,
      this.remove,
      this.logs,
      this.scale,
      this.env,
      this.secret,
      this.harden,
      this.backup,
      this.restore,
      this.storage,
    ],
    handler: () => {},
  });

  public readonly runtimesList = $command({
    name: "list",
    description:
      "The runtime images apps run on, and the digest each is pinned to",
    flags: z.object({
      user: userFlag("The user-mode Bay, even as root"),
      json: z.boolean().optional(),
    }),
    handler: async ({ flags }) => {
      const { runtimes } = await this.call<{
        runtimes: Array<{
          runtime: string;
          major: string;
          ref: string;
          locked: boolean;
        }>;
      }>(flags.user, "GET", "/v1/runtimes");
      if (flags.json) {
        this.out.json(runtimes);
        return;
      }
      for (const r of runtimes)
        this.out.line(
          `${`${r.runtime} ${r.major}`.padEnd(10)} ${r.ref}${r.locked ? " (pulled)" : ""}`,
        );
    },
  });

  public readonly runtimesPull = $command({
    name: "pull",
    description:
      "Resolve each runtime tag to its newest digest; apps take it at their next restart",
    flags: z.object({ user: userFlag("The user-mode Bay, even as root") }),
    handler: async ({ flags }) => {
      const { pulled } = await this.call<{
        pulled: Array<{ tag: string; ref: string }>;
      }>(flags.user, "POST", "/v1/runtimes/pull");
      for (const p of pulled) this.out.line(`${p.tag.padEnd(20)} ${p.ref}`);
    },
  });

  public readonly runtimes = $command({
    name: "runtimes",
    description: "The runtime images apps run on",
    children: [this.runtimesList, this.runtimesPull],
    handler: () => {},
  });
}
