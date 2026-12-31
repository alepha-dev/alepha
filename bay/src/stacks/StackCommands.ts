import {
  machineStackDeployPayloadSchema,
  machineStackRemovePayloadSchema,
} from "@lore/core/machine";
import { AlephaError, $hook, $inject } from "alepha";
import { $logger } from "alepha/logger";

import { ListenerDivert } from "../apps/ListenerDivert.ts";
import { ServiceDumpRegistry } from "../backups/ServiceDumpRegistry.ts";
import { ConfigStore } from "../config/ConfigStore.ts";
import { ControlRefusal, ControlServer } from "../control/ControlServer.ts";
import { BayDaemon } from "../daemon/BayDaemon.ts";
import { appsRestartOn } from "../helpers/appsRestartOn.ts";
import { policyLine } from "../helpers/policy.ts";
import { LoreCommands } from "../link/LoreCommands.ts";
import { MachineInventory } from "../link/MachineInventory.ts";
import { type CommandContext, MachineLink } from "../link/MachineLink.ts";
import { StackBackups } from "./StackBackups.ts";
import { Stacks } from "./Stacks.ts";
import { StackStore } from "./StackStore.ts";

/**
 * Stacks on the wire: the daemon part that opens their TCP ports, the
 * control socket routes `bay stacks` calls, and Lore's `stack-deploy` and
 * `stack-remove` commands. A service's own verbs (`logs`, `start`, `stop`,
 * `restart`, `backup`, `restore`) are the apps' verbs on the member
 * `<stack>.<service>`.
 */
export class StackCommands {
  /** How often the TLS ports look again for a certificate Caddy issued since. */
  protected static readonly TCP_SYNC_EVERY_MILLIS = 5 * 60_000;

  protected static keyOf(value: unknown): { stack: string; env: string } {
    const key = (value as { key?: unknown })?.key;
    if (typeof key !== "string" || key.split("/").length !== 2)
      throw new ControlRefusal("a stack environment is named <stack>/<env>");
    const [stack, env] = key.split("/") as [string, string];
    Stacks.checkNames(stack, env);
    return { stack, env };
  }

  protected static textOf(value: unknown): string {
    return typeof value === "string" ? value : "";
  }

  protected static async refusingAny<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof ControlRefusal) throw error;
      throw new ControlRefusal((error as Error).message);
    }
  }
  protected readonly log = $logger();
  protected readonly config = $inject(ConfigStore);
  protected readonly daemon = $inject(BayDaemon);
  protected readonly control = $inject(ControlServer);
  protected readonly link = $inject(MachineLink);
  protected readonly lore = $inject(LoreCommands);
  protected readonly inventory = $inject(MachineInventory);
  protected readonly stacks = $inject(Stacks);
  protected readonly stackBackups = $inject(StackBackups);
  protected readonly serviceDumps = $inject(ServiceDumpRegistry);
  protected readonly divert = $inject(ListenerDivert);
  protected timer?: ReturnType<typeof setInterval>;
  /** Set until the Bay this one replaces has left. */
  protected takingOver = false;

  protected readonly onConfigure = $hook({
    on: "configure",
    handler: () => {
      // Before "stacks", so it stops after it: a stack operation that part
      // waits for may still open a port.
      this.daemon.register({
        name: "stacks-tcp",
        restartOn: appsRestartOn,
        overlap: true,
        start: async ({ paths, takingOver }) => {
          this.takingOver = Boolean(takingOver);
          if (!this.config.current.apps.enabled) return;
          this.stacks.use(this.config.current.apps.dataDir ?? paths.dataDir);
          await this.stacks.syncTcp();
        },
        // The new connections go to the Bay that took over, if there is one,
        // as the apps proxy's do (#Q6682). A Bay that gives up before it took
        // over is the newcomer itself: it leaves them to the one that stays.
        stop: async () => {
          if (!this.takingOver) {
            await this.divert.leave(this.stacks.tcp.ports());
          }
          this.stacks.tcp.stop();
        },
      });
      this.daemon.register({
        name: "stacks",
        restartOn: appsRestartOn,
        // Not `overlap`: the Bay this one replaces has left.
        start: async ({ paths }) => {
          this.takingOver = false;
          for (const port of this.stacks.tcp.ports()) this.divert.settle(port);
          this.stacks.open();
          if (!this.config.current.apps.enabled) return;
          this.stacks.use(this.config.current.apps.dataDir ?? paths.dataDir);
          await this.stackBackups.sweepRestoreTests().catch((error) =>
            this.log.warn("Sweeping leftover restore-test containers failed", {
              error,
            }),
          );
          // Again: a port the predecessor of a handoff held alone (a Bay from
          // before #Q6459) is free only now.
          await this.stacks.syncTcp();
          this.timer = setInterval(() => {
            this.stacks.syncTcp().catch((error) =>
              this.log.warn("Syncing the stacks' TCP ports failed", {
                error,
              }),
            );
          }, StackCommands.TCP_SYNC_EVERY_MILLIS);
        },
        // A stack operation outlives no stop (#Q5258): its record is written
        // while the state store still takes writes.
        stop: async () => {
          if (this.timer) clearInterval(this.timer);
          this.stacks.close();
          if (!(await this.stacks.drain())) {
            this.log.warn(
              "A stack operation was still running when Bay stopped: what it changes is not recorded",
            );
          }
        },
      });
      this.inventory.register("stacks", async () =>
        this.config.current.apps.enabled
          ? { list: await this.stacks.status().catch(() => []) }
          : undefined,
      );
      this.serviceDumps.register({
        backup: (stack, env, service, options) =>
          this.stackBackups.backup(stack, env, service, options),
        list: (stack, env, service) =>
          this.stackBackups.list(stack, env, service),
        restore: (stack, env, service, key, options) =>
          this.stackBackups.restore(stack, env, service, key, options),
        verify: (stack, env, service, key) =>
          this.stackBackups.verify(stack, env, service, key),
        isStopped: (stack, env) =>
          this.stacks.get(stack, env)?.stopped === true,
      });
      this.registerCommands();
      this.registerRoutes();
    },
  });

  // ---------------------------------------------------------------- the link

  protected registerCommands(): void {
    const handle = (
      kind: string,
      run: (
        id: string,
        payload: unknown,
        context: CommandContext,
      ) => Promise<Record<string, unknown>>,
    ) =>
      this.link.handle(
        kind,
        (command, context) =>
          this.stacks.inFlight.run(async () => {
            try {
              this.stacks.refuseIfStopping();
              if (!this.config.current.apps.enabled)
                throw new AlephaError(
                  "this machine does not run apps (apps:enabled is off)",
                );
              const extra = await run(command.id, command.payload, context);
              await this.lore.finish(
                command.id,
                context,
                {
                  status: "done",
                  ...extra,
                },
                "a stack command's outcome",
              );
            } catch (error) {
              await this.lore.finish(
                command.id,
                context,
                {
                  status: "failed",
                  reason: (error as Error).message.slice(0, 2000),
                },
                "a stack command's outcome",
              );
            }
          }),
        { ledgered: kind === "stack-deploy" },
      );

    handle("stack-deploy", async (id, payload, context) => {
      const cmd = machineStackDeployPayloadSchema.parse(payload);
      const { stack, environment: env } = cmd;
      Stacks.checkNames(stack, env);
      const bundle = await this.lore.pullArtifact(
        this.stacks.rootDir,
        id,
        cmd.artifact.sha256,
        context,
      );
      context.ack("running", { step: "deploying" });
      const vars = await context.api.machineSecrets({ params: { id } });
      if (Object.keys(vars).length) this.stacks.setVars(stack, env, vars);
      this.stacks.setRegistries(
        stack,
        env,
        await context.api.machineRegistries({ params: { id } }),
      );
      await this.stacks.setRoutes(stack, env, cmd.routes, cmd.baseDomain);
      const outcome = await this.stacks.deploy({
        stack,
        env,
        bundle,
        bundleSha256: cmd.artifact.sha256,
      });
      // Lore's deployment row: before the result, which closes the command.
      // A refusal is logged, never a failed deploy: the stack is running.
      await context.api
        .machineOutcome({
          params: { id },
          body: outcome as unknown as Record<string, unknown>,
        })
        .catch((error) =>
          this.log.warn("The stack deploy's outcome did not reach Lore", {
            id,
            error,
          }),
        );
      return {
        release: `revision ${outcome.revision}`,
        running: true,
        ...(outcome.warnings.length
          ? { warning: outcome.warnings.join("; ").slice(0, 2000) }
          : {}),
      };
    });

    handle("stack-remove", async (_id, payload) => {
      const cmd = machineStackRemovePayloadSchema.parse(payload);
      await this.stacks.destroy(cmd.stack, cmd.environment, false);
      return {};
    });
  }

  // ------------------------------------------------------ the control socket

  protected registerRoutes(): void {
    const refusing = <T>(run: () => Promise<T>): Promise<T> =>
      this.stacks.inFlight.run(() =>
        StackCommands.refusingAny(async () => {
          this.stacks.refuseIfStopping();
          return run();
        }),
      );
    this.control.route("GET", "/v1/stacks", () =>
      refusing(async () => ({ stacks: await this.stacks.status() })),
    );
    this.control.route("POST", "/v1/stacks/deploy", ({ body }) =>
      refusing(async () => {
        const { stack, env } = StackCommands.keyOf(body);
        const input = body as {
          bundle?: unknown;
          revision?: unknown;
          dryRun?: unknown;
        };
        if (input.bundle !== undefined && typeof input.bundle !== "string")
          throw new ControlRefusal(
            "bundle is a path to a .tar.gz, .tar.zst or a folder's archive",
          );
        return {
          outcome: await this.stacks.deploy({
            stack,
            env,
            bundle: input.bundle as string | undefined,
            revision:
              input.revision === undefined ? undefined : Number(input.revision),
            dryRun: input.dryRun === true,
          }),
        };
      }),
    );
    this.control.route("POST", "/v1/stacks/rollback", ({ body }) =>
      refusing(async () => {
        const { stack, env } = StackCommands.keyOf(body);
        const record = this.stacks.get(stack, env);
        const wanted = Number((body as { revision?: unknown }).revision);
        const previous =
          wanted ||
          record?.revisions
            .map((r) => r.number)
            .filter((n) => n < (record?.revision ?? 0))
            .sort((a, b) => b - a)[0];
        if (!previous)
          throw new ControlRefusal(
            `${StackStore.stackKey(stack, env)} has no earlier revision to roll back to`,
          );
        return {
          outcome: await this.stacks.deploy({ stack, env, revision: previous }),
        };
      }),
    );
    for (const verb of ["start", "stop"] as const)
      this.control.route("POST", `/v1/stacks/${verb}`, ({ body }) =>
        refusing(async () => {
          const { stack, env } = StackCommands.keyOf(body);
          await this.stacks[verb](stack, env);
          return { ok: true };
        }),
      );
    this.control.route("POST", "/v1/stacks/scale", ({ body }) =>
      refusing(async () => {
        const { stack, env } = StackCommands.keyOf(body);
        const b = body as { service?: unknown; replicas?: unknown };
        return this.stacks.scale(
          stack,
          env,
          StackCommands.textOf(b.service),
          Number(b.replicas),
        );
      }),
    );
    this.control.route("POST", "/v1/stacks/destroy", ({ body }) =>
      refusing(async () => {
        const { stack, env } = StackCommands.keyOf(body);
        return {
          removed: await this.stacks.destroy(
            stack,
            env,
            (body as { purge?: unknown }).purge === true,
          ),
        };
      }),
    );
    this.control.route("POST", "/v1/stacks/logs", ({ body }) =>
      refusing(async () => {
        const { stack, env } = StackCommands.keyOf(body);
        const b = body as { service?: unknown; lines?: unknown };
        return {
          text: await this.stacks.logs(
            stack,
            env,
            typeof b.service === "string" ? b.service : undefined,
            Number(b.lines) || 200,
          ),
        };
      }),
    );
    this.control.route("POST", "/v1/stacks/env", ({ body }) =>
      refusing(async () => {
        const { stack, env } = StackCommands.keyOf(body);
        const b = body as { set?: Record<string, string>; unset?: string[] };
        const changed = b.set ? this.stacks.setVars(stack, env, b.set) : [];
        const removed = b.unset
          ? this.stacks.unsetVars(stack, env, b.unset)
          : [];
        return {
          changed,
          removed,
          keys: Object.keys(this.stacks.vars(stack, env)).sort(),
        };
      }),
    );
    this.control.route("POST", "/v1/stacks/routes", ({ body }) =>
      refusing(async () => {
        const { stack, env } = StackCommands.keyOf(body);
        const b = body as {
          routes?: Array<{ service: string; domain: string }>;
          baseDomain?: string;
        };
        await this.stacks.setRoutes(stack, env, b.routes, b.baseDomain);
        const record = this.stacks.get(stack, env);
        return { routes: record?.routes ?? [], baseDomain: record?.baseDomain };
      }),
    );
    this.control.route("POST", "/v1/stacks/backup", ({ body }) =>
      refusing(async () => {
        const { stack, env } = StackCommands.keyOf(body);
        const b = body as { service?: unknown; tag?: unknown };
        const service = StackCommands.textOf(b.service);
        const tag = typeof b.tag === "string" ? b.tag : undefined;
        return {
          backup: await this.stackBackups.backup(stack, env, service, {
            trigger: "manual",
            tag,
          }),
        };
      }),
    );
    this.control.route("POST", "/v1/stacks/backup/policy", ({ body }) =>
      refusing(async () => {
        const { stack, env } = StackCommands.keyOf(body);
        const b = body as { service?: unknown; policy?: unknown };
        const effective = await this.stackBackups.setPolicy(
          stack,
          env,
          StackCommands.textOf(b.service),
          b.policy,
        );
        return { policy: policyLine(effective) };
      }),
    );
    this.control.route("POST", "/v1/stacks/backup/verify", ({ body }) =>
      refusing(async () => {
        const { stack, env } = StackCommands.keyOf(body);
        const b = body as { service?: unknown; backup?: unknown };
        return {
          verify: await this.stackBackups.verify(
            stack,
            env,
            StackCommands.textOf(b.service),
            typeof b.backup === "string" ? b.backup : undefined,
          ),
        };
      }),
    );
    this.control.route("POST", "/v1/stacks/backups", ({ body }) =>
      refusing(async () => {
        const { stack, env } = StackCommands.keyOf(body);
        const b = body as { service?: unknown; plan?: unknown };
        const service = StackCommands.textOf(b.service);
        if (b.plan === true) {
          return { plan: await this.stackBackups.plan(stack, env, service) };
        }
        return this.stackBackups.summary(stack, env, service);
      }),
    );
    this.control.route("POST", "/v1/stacks/restore", ({ body }) =>
      refusing(async () => {
        const { stack, env } = StackCommands.keyOf(body);
        const b = body as { service?: unknown; backup?: unknown };
        return {
          restored: await this.stackBackups.restore(
            stack,
            env,
            StackCommands.textOf(b.service),
            typeof b.backup === "string" ? b.backup : undefined,
          ),
        };
      }),
    );
  }
}
