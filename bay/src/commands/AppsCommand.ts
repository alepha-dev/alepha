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
import {
  envAssignments,
  envSetFlag,
  envStdinArg,
} from "../helpers/envFlags.ts";
import { appKeyArg, formatMib, userFlag } from "../helpers/flags.ts";
import type {
  AppStatusRow,
  ControlMethod,
  ControlPathFor,
  ControlRequest,
  ControlResponse,
  ControlRouteKey,
} from "../schemas/controlSchema.ts";
import { AppsBackupCommand } from "./AppsBackupCommand.ts";
import { AppsSecretCommand } from "./AppsSecretCommand.ts";
import { AppsStorageCommand } from "./AppsStorageCommand.ts";

/** `bay apps ...`: the apps this machine runs, through the control socket. */
export class AppsCommand {
  protected static readonly REQUEST_TIMEOUT_MS = 30 * 60_000;

  protected readonly paths = $inject(BayPaths);
  protected readonly control = $inject(ControlClient);
  protected readonly out = $inject(BayOutput);
  protected readonly backupCmd = $inject(AppsBackupCommand);
  protected readonly secretCmd = $inject(AppsSecretCommand);
  protected readonly storageCmd = $inject(AppsStorageCommand);

  protected call<M extends ControlMethod, P extends ControlPathFor<M>>(
    user: boolean | undefined,
    method: M,
    path: P,
    body?: ControlRequest<`${M} ${P}` & ControlRouteKey>,
  ): Promise<ControlResponse<`${M} ${P}` & ControlRouteKey>> {
    return this.control.requestWaiting(
      this.paths.controlSocket(user),
      method,
      path,
      body,
      AppsCommand.REQUEST_TIMEOUT_MS,
    );
  }

  protected printStatus(apps: AppStatusRow[]): void {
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
      const { apps } = await this.call(flags.user, "GET", "/v1/apps");
      if (flags.json) this.out.json(apps);
      else this.printStatus(apps);
    },
  });

  public readonly status = $command({
    name: "status",
    description: "One app: its state, release, image and limits",
    args: appKeyArg(),
    flags: z.object({
      user: userFlag("The user-mode Bay, even as root"),
      json: z.boolean().optional(),
    }),
    handler: async ({ args, flags }) => {
      const { apps } = await this.call(flags.user, "POST", "/v1/apps/status", {
        key: args,
      });
      const a = apps[0]!;
      if (flags.json) {
        this.out.json(a);
        return;
      }
      this.out.line(`app       ${a.key}`);
      this.out.line(`state     ${a.state}`);
      this.out.line(`release   ${a.release}`);
      this.out.line(`runtime   ${a.runtime}${a.image ? ` (${a.image})` : ""}`);
      if (a.volumes?.length) {
        this.out.line(
          `volumes   ${a.volumes.map((v) => `${v.name}:${v.target}${v.readOnly ? ":ro" : ""}`).join(", ")}`,
        );
      }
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
        `limits    memory ${formatMib(a.memoryBytes)}, pids ${a.pidsLimit ?? "default"}`,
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
      volume: z
        .array(z.text())
        .describe(
          "A Docker named volume mounted into an image app: /target or name:/target (repeatable)",
        )
        .optional(),
      secretsFile: z
        .text({ description: "A file of KEY=VALUE lines merged into its .env" })
        .optional(),
      backupPolicy: z
        .text({
          size: "rich",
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
      let body: ControlRequest<"POST /v1/apps/deploy">;
      if (flags.image) {
        if (args) throw new UsageError("give an artifact or --image, not both");
        if (!flags.name) throw new UsageError("an image deploy needs --name");
        body = {
          image: flags.image,
          port: flags.port,
          healthPath: flags.health,
          volumes: flags.volume,
          name: flags.name,
          env: flags.env,
          domains: flags.domain,
          secretsText,
          replicas: flags.replicas,
        };
      } else {
        if (flags.volume?.length)
          throw new UsageError("--volume is only for --image deploys");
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
      let result: ControlResponse<"POST /v1/apps/deploy">;
      try {
        result = await this.call(flags.user, "POST", "/v1/apps/deploy", body);
      } finally {
        if (spooled) rmSync(dirname(spooled), { recursive: true, force: true });
      }
      if (flags.json) {
        this.out.json(result);
        return;
      }
      const previous = "previous" in result ? result.previous : undefined;
      this.out.line(
        `deployed ${result.key}: release ${result.release}${previous ? ` (was ${previous})` : ""}`,
      );
      if (result.url) this.out.line(`serving ${result.url}`);
      if (result.image) this.out.line(`image ${result.image}`);
      if ("healthCheck" in result && result.healthCheck)
        this.out.line(`ready by ${result.healthCheck}`);
      if ("warning" in result && result.warning)
        this.out.line(`warning: ${result.warning}`);
    },
  });

  protected verb(
    name: "start" | "stop" | "restart" | "remove",
    description: string,
  ) {
    return $command({
      name,
      description,
      args: appKeyArg(),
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
    args: appKeyArg(),
    flags: z.object({
      user: userFlag("The user-mode Bay, even as root"),
      lines: z.number().int().min(1).max(5000).default(200),
      replica: z
        .text({ description: "One replica's index, or all (the default)" })
        .regex(/^(all|[1-9][0-9]?)$/)
        .optional(),
    }),
    handler: async ({ args, flags }) => {
      const { lines } = await this.call(flags.user, "POST", "/v1/apps/logs", {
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
      appKeyArg(),
      z.number().int().min(1).max(32).meta({ title: "replicas" }),
    ]),
    flags: z.object({ user: userFlag("The user-mode Bay, even as root") }),
    handler: async ({ args, flags }) => {
      const result = await this.call(flags.user, "POST", "/v1/apps/scale", {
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
      "An app's own variables: list them, or --set KEY=VALUE, - for KEY=VALUE lines on stdin (out of the process table), --unset KEY (restarts it)",
    args: z.tuple([appKeyArg(), envStdinArg()]),
    flags: z.object({
      user: userFlag("The user-mode Bay, even as root"),
      set: envSetFlag(),
      unset: z.array(z.text()).describe("KEY (repeatable)").optional(),
      json: z.boolean().optional(),
      names: z
        .boolean()
        .describe("Only the names of its own variables, as JSON")
        .optional(),
    }),
    handler: async ({ args, flags }) => {
      const [app, source] = args;
      const set = await envAssignments(source, flags.set);
      // `-` sets, even with nothing to read: it never lists the values.
      if (source || flags.set?.length || flags.unset?.length) {
        const { changed } = await this.call(
          flags.user,
          "POST",
          "/v1/apps/env/set",
          {
            key: app,
            set,
            unset: flags.unset ?? [],
          },
        );
        this.out.line(
          changed.length
            ? `changed ${changed.join(", ")}; ${app} restarted`
            : "nothing changed",
        );
        return;
      }
      const env = await this.call(flags.user, "POST", "/v1/apps/env", {
        key: app,
      });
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

  public readonly harden = $command({
    name: "harden",
    description:
      "Set an app's memory and pids ceilings, and relax or enforce its hardening (restarts it)",
    args: appKeyArg(),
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
      const r = await this.call(flags.user, "POST", "/v1/apps/harden", {
        key: args,
        memory: flags.memory,
        pids: flags.pids,
        relax: flags.relax,
        enforce: flags.enforce,
      });
      this.out.line(
        `${args}: memory ${formatMib(r.memoryBytes)}, pids ${r.pidsLimit ?? "default"}, relaxed ${r.relaxed.length ? r.relaxed.join(", ") : "nothing"}`,
      );
    },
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
      this.secretCmd.secret,
      this.harden,
      this.backupCmd.backup,
      this.backupCmd.restore,
      this.storageCmd.storage,
    ],
    handler: () => {},
  });
}
