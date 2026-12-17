import { chmodSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { $inject, z } from "alepha";
import { $command, UsageError } from "alepha/command";
import { ShellProvider } from "alepha/system";

import { ControlClient } from "../control/ControlClient.ts";
import { BayOutput } from "../core/BayOutput.ts";
import { BayPaths } from "../core/BayPaths.ts";
import { parseAssignments } from "../helpers/appEnv.ts";
import { userFlag } from "../helpers/flags.ts";

interface StackStatus {
  key: string;
  revision: number;
  stopped: boolean;
  tcp: number[];
  services: Array<{
    service: string;
    kind: string;
    state: string;
    domains: string[];
  }>;
}

interface Outcome {
  stack: string;
  env: string;
  revision: number;
  dryRun?: boolean;
  plan: { created: string[]; changed: string[]; removed: string[] };
  members: Array<{
    service: string;
    kind: string;
    domains?: string[];
    port?: number;
  }>;
  pending: string[];
  warnings: string[];
}

export class StacksCommand {
  protected static readonly keyArg = z.text({
    title: "stack",
    description: "<stack>/<env>",
  });

  /**
   * `KEY=VALUE` lines read on stdin, as a `.env` file writes them: quotes
   * stripped (`A="1"` is `1`), comments and blanks skipped, a key twice
   * refused.
   */
  public static stdinAssignments(text: string): Record<string, string> {
    try {
      return parseAssignments(text);
    } catch (error) {
      throw new UsageError((error as Error).message);
    }
  }
  protected readonly paths = $inject(BayPaths);
  protected readonly control = $inject(ControlClient);
  protected readonly out = $inject(BayOutput);
  protected readonly shell = $inject(ShellProvider);

  protected call<T>(
    user: boolean | undefined,
    path: string,
    body?: unknown,
  ): Promise<T> {
    return this.control.request<T>(
      this.paths.controlSocket(user),
      body === undefined ? "GET" : "POST",
      path,
      body,
      30 * 60_000,
    );
  }

  protected printOutcome(o: Outcome): void {
    this.out.line(
      `${o.dryRun ? "would deploy" : "deployed"} ${o.stack}/${o.env}: revision ${o.revision}`,
    );
    for (const [what, list] of [
      ["created", o.plan.created],
      ["changed", o.plan.changed],
      ["removed", o.plan.removed],
    ] as const)
      if (list.length) this.out.line(`  ${what}: ${list.join(", ")}`);
    for (const m of o.members)
      this.out.line(
        `  ${m.service.padEnd(20)} ${m.kind.padEnd(8)} ${(m.domains ?? []).join(" ")}`,
      );
    for (const p of o.pending) this.out.line(`  pending ${p}`);
    for (const w of o.warnings) this.out.line(`  warning: ${w}`);
  }

  public readonly list = $command({
    name: "list",
    description: "The stack environments this machine runs",
    flags: z.object({
      user: userFlag("The user-mode Bay, even as root"),
      json: z.boolean().optional(),
    }),
    handler: async ({ flags }) => {
      const { stacks } = await this.call<{ stacks: StackStatus[] }>(
        flags.user,
        "/v1/stacks",
      );
      if (flags.json) return this.out.json(stacks);
      if (!stacks.length) return this.out.line("no stacks");
      for (const s of stacks) {
        this.out.line(
          `${s.key.padEnd(32)} r${s.revision}${s.stopped ? " stopped" : ""}${s.tcp.length ? ` tcp ${s.tcp.join(",")}` : ""}`,
        );
        for (const svc of s.services)
          this.out.line(
            `  ${svc.service.padEnd(20)} ${svc.kind.padEnd(8)} ${svc.state.padEnd(10)} ${svc.domains.join(" ")}`,
          );
      }
    },
  });

  public readonly deploy = $command({
    name: "deploy",
    description:
      "Deploy a stack revision: a folder holding a compose file, or its .tar.gz/.tar.zst",
    args: z.tuple([
      StacksCommand.keyArg,
      z
        .text({ title: "bundle", description: "the folder or archive" })
        .optional(),
    ]),
    flags: z.object({
      user: userFlag("The user-mode Bay, even as root"),
      dryRun: z
        .boolean()
        .describe("Validate and show the plan; change nothing")
        .optional(),
      json: z.boolean().optional(),
    }),
    handler: async ({ args, flags }) => {
      const [key, source] = args;
      let bundle: string | undefined;
      let spool: string | undefined;
      if (source) {
        bundle = resolve(source);
        if (statSync(bundle).isDirectory()) {
          // Packed where Bay can read it, then removed whatever happens.
          spool = mkdtempSync(join(tmpdir(), "bay-stack-"));
          const archive = join(spool, "bundle.tar.gz");
          const tar = await this.shell.capture([
            "tar",
            "-czf",
            archive,
            "-C",
            bundle,
            ".",
          ]);
          if (tar.exitCode !== 0)
            throw new UsageError(`tar failed: ${tar.stderr}`);
          chmodSync(spool, 0o755);
          chmodSync(archive, 0o644);
          bundle = archive;
        }
      }
      try {
        const { outcome } = await this.call<{ outcome: Outcome }>(
          flags.user,
          "/v1/stacks/deploy",
          {
            key,
            bundle,
            dryRun: flags.dryRun,
          },
        );
        if (flags.json) this.out.json(outcome);
        else this.printOutcome(outcome);
      } finally {
        if (spool) rmSync(spool, { recursive: true, force: true });
      }
    },
  });

  public readonly rollback = $command({
    name: "rollback",
    description:
      "Run an earlier revision again, on the image digests it recorded",
    args: StacksCommand.keyArg,
    flags: z.object({
      user: userFlag("The user-mode Bay, even as root"),
      revision: z
        .number()
        .int()
        .describe("The revision (default: the one before)")
        .optional(),
    }),
    handler: async ({ args, flags }) => {
      const { outcome } = await this.call<{ outcome: Outcome }>(
        flags.user,
        "/v1/stacks/rollback",
        {
          key: args,
          revision: flags.revision,
        },
      );
      this.printOutcome(outcome);
    },
  });

  protected lifecycle(name: "start" | "stop") {
    return $command({
      name,
      description:
        name === "stop"
          ? "Stop every service, durably"
          : "Start a stopped stack",
      args: StacksCommand.keyArg,
      flags: z.object({ user: userFlag("The user-mode Bay, even as root") }),
      handler: async ({ args, flags }) => {
        await this.call(flags.user, `/v1/stacks/${name}`, { key: args });
        this.out.line(`${args}: ${name === "stop" ? "stopped" : "started"}`);
      },
    });
  }

  public readonly start = this.lifecycle("start");
  public readonly stop = this.lifecycle("stop");

  public readonly destroy = $command({
    name: "destroy",
    description:
      "Take a stack environment down and forget it; its volumes and variables stay unless --purge",
    args: StacksCommand.keyArg,
    flags: z.object({
      user: userFlag("The user-mode Bay, even as root"),
      purge: z
        .boolean()
        .describe("Delete its volumes and variables too: no backup undoes it")
        .optional(),
    }),
    handler: async ({ args, flags }) => {
      const { removed } = await this.call<{ removed: string[] }>(
        flags.user,
        "/v1/stacks/destroy",
        {
          key: args,
          purge: flags.purge,
        },
      );
      this.out.line(
        `${args}: destroyed (${removed.join(", ") || "no service"})${flags.purge ? ", data purged" : ""}`,
      );
    },
  });

  public readonly logs = $command({
    name: "logs",
    description: "The last lines of a stack's services, or of one",
    args: z.tuple([
      StacksCommand.keyArg,
      z.text({ title: "service" }).optional(),
    ]),
    flags: z.object({
      user: userFlag("The user-mode Bay, even as root"),
      lines: z.number().int().optional(),
    }),
    handler: async ({ args, flags }) => {
      const { text } = await this.call<{ text: string }>(
        flags.user,
        "/v1/stacks/logs",
        {
          key: args[0],
          service: args[1],
          lines: flags.lines,
        },
      );
      this.out.line(text.trimEnd());
    },
  });

  public readonly env = $command({
    name: "env",
    description:
      "A stack environment's variables: --set KEY=VALUE, - for KEY=VALUE lines on stdin (out of the process table), --unset KEY, or list their names",
    args: z.tuple([
      StacksCommand.keyArg,
      z
        .text({ title: "-", description: "read KEY=VALUE lines from stdin" })
        .optional(),
    ]),
    flags: z.object({
      user: userFlag("The user-mode Bay, even as root"),
      set: z.array(z.text()).describe("KEY=VALUE (repeatable)").optional(),
      unset: z
        .array(z.text())
        .describe("A variable to remove (repeatable)")
        .optional(),
    }),
    handler: async ({ args, flags }) => {
      const set: Record<string, string> = {};
      if (args[1] !== undefined && args[1] !== "-")
        throw new UsageError(
          `${args[1]}: give variables with --set KEY=VALUE, or - to read them from stdin`,
        );
      if (args[1] === "-")
        Object.assign(
          set,
          StacksCommand.stdinAssignments(await Bun.stdin.text()),
        );
      // A --set value is literal: the shell has already taken its quotes.
      for (const pair of flags.set ?? []) {
        const i = pair.indexOf("=");
        if (i < 1) throw new UsageError(`${pair} is not KEY=VALUE`);
        set[pair.slice(0, i)] = pair.slice(i + 1);
      }
      const r = await this.call<{
        changed: string[];
        removed: string[];
        keys: string[];
      }>(flags.user, "/v1/stacks/env", {
        key: args[0],
        set,
        unset: flags.unset,
      });
      if (r.changed.length) this.out.line(`set ${r.changed.join(", ")}`);
      if (r.removed.length) this.out.line(`unset ${r.removed.join(", ")}`);
      this.out.line(r.keys.join("\n") || "no variable");
    },
  });

  public readonly route = $command({
    name: "route",
    description:
      "A stack environment's full-domain routes (--route service=domain, replacing them all) and base domain",
    args: StacksCommand.keyArg,
    flags: z.object({
      user: userFlag("The user-mode Bay, even as root"),
      route: z
        .array(z.text())
        .describe(
          "service=domain (repeatable); all of them, replacing the rest",
        )
        .optional(),
      baseDomain: z
        .text({ description: "What route labels resolve against" })
        .optional(),
    }),
    handler: async ({ args, flags }) => {
      const pairs = flags.route;
      const routes = pairs?.length
        ? pairs.map((pair) => {
            const [service, domain] = pair.split("=");
            if (!service || !domain)
              throw new UsageError(`${pair} is not service=domain`);
            return { service, domain };
          })
        : undefined;
      const r = await this.call<{
        routes: Array<{ service: string; domain: string }>;
        baseDomain?: string;
      }>(flags.user, "/v1/stacks/routes", {
        key: args,
        routes,
        baseDomain: flags.baseDomain,
      });
      if (r.baseDomain) this.out.line(`base ${r.baseDomain}`);
      for (const route of r.routes)
        this.out.line(`${route.domain} -> ${route.service}`);
      this.out.line("deploy the stack again to apply them");
    },
  });

  public readonly backup = $command({
    name: "backup",
    description:
      "Back up one service now by its x-lore.backup, restore-test the newest dump (--verify), or set its operator backup policy",
    args: z.tuple([StacksCommand.keyArg, z.text({ title: "service" })]),
    flags: z.object({
      user: userFlag("The user-mode Bay, even as root"),
      json: z.boolean().optional(),
      tag: z
        .text({ description: "Tag the backup taken (e.g. pre-deploy)" })
        .optional(),
      verify: z
        .boolean()
        .describe(
          "Restore-test the newest dump in an isolated throwaway container (does not take a dump)",
        )
        .optional(),
      policy: z
        .text({
          description:
            "Set the operator policy as JSON (- for stdin), or `clear` to remove it (does not take a dump)",
        })
        .optional(),
    }),
    handler: async ({ args, flags }) => {
      const modes = [
        flags.policy !== undefined ? "--policy" : undefined,
        flags.verify ? "--verify" : undefined,
        flags.tag !== undefined ? "--tag" : undefined,
      ].filter(Boolean);
      if (modes.length > 1)
        throw new UsageError(`${modes.join(" and ")} cannot be combined`);
      if (flags.policy !== undefined) {
        const raw =
          flags.policy === "-" ? await Bun.stdin.text() : flags.policy;
        const policy = raw.trim() === "clear" ? null : JSON.parse(raw);
        const res = await this.call<{ policy: string }>(
          flags.user,
          "/v1/stacks/backup/policy",
          { key: args[0], service: args[1], policy },
        );
        if (flags.json) this.out.json(res);
        else this.out.line(res.policy);
        return;
      }
      if (flags.verify) {
        const { verify } = await this.call<{
          verify: {
            key: string;
            ok: boolean;
            durationMs: number;
            counts?: {
              tables: number;
              foreignKeys?: number;
              indexes?: number;
              sequences?: number;
            };
          };
        }>(flags.user, "/v1/stacks/backup/verify", {
          key: args[0],
          service: args[1],
        });
        if (flags.json) {
          this.out.json(verify);
          return;
        }
        const counts = verify.counts
          ? `, ${verify.counts.tables} tables${verify.counts.foreignKeys !== undefined ? `, ${verify.counts.foreignKeys} FKs, ${verify.counts.indexes} indexes, ${verify.counts.sequences} sequences` : ""}`
          : "";
        this.out.line(
          `restore test passed on ${verify.key} (${verify.durationMs} ms${counts})`,
        );
        return;
      }
      const { backup } = await this.call<{
        backup: {
          key: string;
          bytes: number;
          storedBytes: number;
          pruned: number;
          tag?: string;
        };
      }>(flags.user, "/v1/stacks/backup", {
        key: args[0],
        service: args[1],
        tag: flags.tag,
      });
      if (flags.json) this.out.json(backup);
      else
        this.out.line(
          `backed up ${args[1]}: ${backup.key} (${backup.bytes} bytes, ${backup.pruned} pruned)`,
        );
    },
  });

  public readonly backups = $command({
    name: "backups",
    description: "One service's backups and policy, newest first",
    args: z.tuple([StacksCommand.keyArg, z.text({ title: "service" })]),
    flags: z.object({
      user: userFlag("The user-mode Bay, even as root"),
      json: z.boolean().optional(),
      plan: z
        .boolean()
        .describe("Show what retention keeps and deletes now, and why")
        .optional(),
    }),
    handler: async ({ args, flags }) => {
      if (flags.plan) {
        const { plan } = await this.call<{
          plan: {
            policy: string;
            prunes: boolean;
            backups: Array<{
              key: string;
              at: string;
              tag?: string;
              keep: boolean;
              reasons: string[];
            }>;
          };
        }>(flags.user, "/v1/stacks/backups", {
          key: args[0],
          service: args[1],
          plan: true,
        });
        if (flags.json) {
          this.out.json(plan);
          return;
        }
        this.out.line(plan.policy);
        for (const b of plan.backups) {
          const tag = b.tag ? ` [${b.tag}]` : "";
          this.out.line(
            `${b.keep ? "keep  " : "delete"} ${b.at}${tag}  ${b.reasons.join(", ")}`,
          );
        }
        return;
      }
      const res = await this.call<{
        policy?: string;
        lastVerify?: {
          at: string;
          key: string;
          ok: boolean;
          error?: string;
          durationMs?: number;
          counts?: {
            tables: number;
            foreignKeys?: number;
            indexes?: number;
            sequences?: number;
          };
        };
        backups: Array<{
          key: string;
          at: string;
          storedBytes: number;
          tag?: string;
        }>;
      }>(flags.user, "/v1/stacks/backups", { key: args[0], service: args[1] });
      if (flags.json) {
        this.out.json(res);
        return;
      }
      if (res.policy) this.out.line(`policy: ${res.policy}`);
      if (res.lastVerify) {
        const v = res.lastVerify;
        if (v.ok) {
          const dur = v.durationMs !== undefined ? `${v.durationMs} ms` : "";
          const counts = v.counts
            ? `${v.counts.tables} tables${v.counts.foreignKeys !== undefined ? `, ${v.counts.foreignKeys} FKs, ${v.counts.indexes} indexes, ${v.counts.sequences} sequences` : ""}`
            : "";
          const detail = [dur, counts].filter(Boolean).join(", ");
          this.out.line(
            `verify: ok at ${v.at}${detail ? ` (${detail})` : ""} [${v.key}]`,
          );
        } else {
          this.out.line(
            `verify: FAILED at ${v.at}: ${v.error ?? "unknown error"} [${v.key}]`,
          );
        }
      }
      if (!res.backups.length) {
        this.out.line("no backup");
        return;
      }
      for (const b of res.backups) {
        const tag = b.tag ? `  [${b.tag}]` : "";
        this.out.line(
          `${b.at}  ${String(b.storedBytes).padStart(10)}  ${b.key}${tag}`,
        );
      }
    },
  });

  public readonly restore = $command({
    name: "restore",
    description:
      "Put one service's backup back in place of its live data (default: the newest)",
    args: z.tuple([StacksCommand.keyArg, z.text({ title: "service" })]),
    flags: z.object({
      user: userFlag("The user-mode Bay, even as root"),
      backup: z
        .text({ description: "The backup key (bay stacks backups)" })
        .optional(),
    }),
    handler: async ({ args, flags }) => {
      const { restored } = await this.call<{ restored: { key: string } }>(
        flags.user,
        "/v1/stacks/restore",
        { key: args[0], service: args[1], backup: flags.backup },
      );
      this.out.line(`restored ${args[1]} from ${restored.key}`);
    },
  });

  public readonly scale = $command({
    name: "scale",
    description:
      "Run an app service at N replicas, live; kept until the compose file declares x-lore.replicas",
    args: z.tuple([
      StacksCommand.keyArg,
      z.text({ title: "service" }),
      z.number().int().min(1).max(32).meta({ title: "replicas" }),
    ]),
    flags: z.object({ user: userFlag("The user-mode Bay, even as root") }),
    handler: async ({ args, flags }) => {
      const result = await this.call<{
        key: string;
        from: number;
        to: number;
        applied: boolean;
      }>(flags.user, "/v1/stacks/scale", {
        key: args[0],
        service: args[1],
        replicas: args[2],
      });
      this.out.line(
        result.applied
          ? `${result.key}: ${result.from} -> ${result.to} replicas`
          : `${result.key}: runs at ${result.to} replicas from its next start`,
      );
    },
  });

  public readonly stacks = $command({
    name: "stacks",
    description: "The Compose stacks this machine runs (Linux)",
    children: [
      this.list,
      this.deploy,
      this.rollback,
      this.start,
      this.stop,
      this.destroy,
      this.logs,
      this.scale,
      this.env,
      this.route,
      this.backup,
      this.backups,
      this.restore,
    ],
    handler: () => {},
  });
}
