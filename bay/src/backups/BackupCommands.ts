import {
  machineAppBackupPayloadSchema,
  machineAppBackupPolicyPayloadSchema,
  machineAppPayloadSchema,
  machineAppRestorePayloadSchema,
} from "@lore/core/machine";
import { $hook, $inject, AlephaError } from "alepha";

import { AppStore } from "../apps/AppStore.ts";
import { ConfigStore } from "../config/ConfigStore.ts";
import { ControlServer } from "../control/ControlServer.ts";
import { ControlRefusal } from "../errors/BayErrors.ts";
import { policyLine } from "../helpers/policy.ts";
import { LoreCommands } from "../link/LoreCommands.ts";
import { type CommandContext, MachineLink } from "../link/MachineLink.ts";
import { BackupInventory } from "./BackupInventory.ts";
import { Backups, type RestoreOptions } from "./Backups.ts";
import { ServiceDumpRegistry } from "./ServiceDumpRegistry.ts";

/**
 * Control-socket routes and Lore link command bindings for app backups and
 * Compose-service dumps.
 */
export class BackupCommands {
  protected readonly config = $inject(ConfigStore);
  protected readonly control = $inject(ControlServer);
  protected readonly link = $inject(MachineLink);
  protected readonly lore = $inject(LoreCommands);
  protected readonly store = $inject(AppStore);
  protected readonly backups = $inject(Backups);
  protected readonly serviceDumps = $inject(ServiceDumpRegistry);

  protected readonly onConfigure = $hook({
    on: "configure",
    handler: () => {
      this.registerRoutes();
      this.registerCommands();
    },
  });

  /**
   * A restore as Lore's host vocabulary sends it (#Q5091): its fields under
   * `restore`, beside the copy's `app` and `environment`. Flattened, the
   * fields at the top level winning; anything else passes as it is.
   */
  public static flatRestore(payload: unknown): unknown {
    if (!payload || typeof payload !== "object") return payload;
    const { restore, ...rest } = payload as Record<string, unknown>;
    if (!restore || typeof restore !== "object") return payload;
    return { ...(restore as Record<string, unknown>), ...rest };
  }

  protected composeMember(
    key: string,
  ): { stack: string; env: string; service: string } | undefined {
    const app = this.store.get(key);
    if (!app || !AppStore.isComposeMember(app)) return undefined;
    this.serviceDumps.require();
    return { stack: app.stack!, env: app.env, service: app.service! };
  }

  protected registerRoutes(): void {
    const keyOf = (body: unknown) => {
      const key = (body as { key?: unknown })?.key;
      if (typeof key !== "string" || !key)
        throw new ControlRefusal("name the app: name/env");
      return key;
    };
    this.control.route("POST", "/v1/apps/backup", ({ body }) => {
      const b = body as { tag?: string };
      return this.backups.backup(keyOf(body), {
        trigger: "manual",
        tag: b.tag,
      });
    });
    this.control.route("POST", "/v1/apps/backup/status", ({ body }) =>
      this.backups.status(keyOf(body)),
    );
    this.control.route("POST", "/v1/apps/backup/list", ({ body }) =>
      this.backups.list(keyOf(body)),
    );
    this.control.route("POST", "/v1/apps/backup/plan", ({ body }) =>
      this.backups.plan(keyOf(body)),
    );
    this.control.route("POST", "/v1/apps/backup/verify", ({ body }) =>
      this.backups.verify(keyOf(body)),
    );
    this.control.route("POST", "/v1/apps/backup/policy", async ({ body }) => {
      try {
        return policyLine(
          await this.backups.setPolicy(
            keyOf(body),
            (body as { policy?: unknown }).policy,
          ),
        );
      } catch (error) {
        if (error instanceof ControlRefusal) throw error;
        throw new ControlRefusal((error as Error).message);
      }
    });
    this.control.route("POST", "/v1/apps/restore", ({ body }) => {
      const b = body as Omit<RestoreOptions, "key"> & {
        backup?: string;
        dismiss?: boolean;
      };
      const key = keyOf(body);
      if (b.dismiss) return this.backups.dismiss(key);
      return this.backups.restore(key, {
        key: b.backup,
        at: b.at,
        dryRun: b.dryRun,
        withKey: b.withKey,
        reason: b.reason,
        trigger: "cli",
      });
    });
    this.control.route("GET", "/v1/backups/target", () => this.backups.probe());
  }

  protected registerCommands(): void {
    const keyOf = (cmd: {
      app: string;
      project?: string;
      environment: string;
    }) =>
      AppStore.appKey(
        cmd.project ? `${cmd.project}-${cmd.app}` : cmd.app,
        cmd.environment,
      );
    const handle = (
      kind: string,
      run: (
        payload: unknown,
        context: CommandContext,
      ) => Promise<Record<string, unknown>>,
    ) =>
      this.link.handle(kind, async (command, context) => {
        try {
          if (!this.config.current.apps.enabled)
            throw new AlephaError(
              "this machine does not run apps (apps:enabled is off)",
            );
          const backup = await run(command.payload, context);
          await this.lore.finish(
            command.id,
            context,
            { status: "done", backup },
            "a backup command's outcome",
          );
        } catch (error) {
          await this.lore.finish(
            command.id,
            context,
            {
              status: "failed",
              reason: BackupInventory.clip((error as Error).message),
            },
            "a backup command's outcome",
          );
        }
      });
    handle("backup", async (payload) => {
      const cmd = machineAppBackupPayloadSchema.parse(payload);
      const member = this.composeMember(keyOf(cmd));
      if (member)
        return this.serviceDumps
          .require()
          .backup(member.stack, member.env, member.service, {
            trigger: "console",
            tag: cmd.tag,
          });
      const r = await this.backups.backup(keyOf(cmd), {
        trigger: "console",
        tag: cmd.tag,
      });
      return {
        key: r.key,
        files: r.files,
        rawBytes: r.rawBytes,
        storedBytes: r.storedBytes,
        pruned: r.pruned.length,
        pruneSuspended: r.pruneSuspended,
      };
    });
    const listBackups = async (payload: unknown) => {
      const cmd = machineAppPayloadSchema.parse(payload);
      const key = keyOf(cmd);
      const member = this.composeMember(key);
      const backups = member
        ? await this.serviceDumps
            .require()
            .list(member.stack, member.env, member.service)
        : await this.backups.list(key);
      return { count: backups.length, backups: backups.slice(0, 500) };
    };
    handle("backups", listBackups);
    handle("backups-list", listBackups);
    handle("restore", async (payload) => {
      const cmd = machineAppRestorePayloadSchema.parse(
        BackupCommands.flatRestore(payload),
      );
      if (!cmd.dryRun && !cmd.reason)
        throw new AlephaError(
          "a restore overwrites the live database: say why (reason), or ask for a dry run",
        );
      const member = this.composeMember(keyOf(cmd));
      if (member) {
        if (cmd.dryRun)
          throw new AlephaError(
            "a service dump has no dry run: restore it, or take a backup first",
          );
        return this.serviceDumps
          .require()
          .restore(member.stack, member.env, member.service, cmd.key, {
            reason: cmd.reason,
            trigger: "console",
          });
      }
      return this.backups.restore(keyOf(cmd), { ...cmd, trigger: "console" });
    });
    handle("backup-verify", async (payload) => {
      const cmd = machineAppRestorePayloadSchema.parse(
        BackupCommands.flatRestore(payload),
      );
      const key = keyOf(cmd);
      const member = this.composeMember(key);
      if (member) {
        const dumps = this.serviceDumps.require();
        if (dumps.verify) {
          return dumps.verify(member.stack, member.env, member.service, cmd.key);
        }
      }
      return this.backups.verify(key, { key: cmd.key, at: cmd.at });
    });
    handle("backup-policy", async (payload) => {
      const cmd = machineAppBackupPolicyPayloadSchema.parse(payload);
      return {
        policy: policyLine(
          await this.backups.setPolicy(keyOf(cmd), cmd.policy),
        ),
      };
    });
    handle("backup-probe", async () => ({ ...(await this.backups.probe()) }));
    handle("target-probe", async () => ({ ...(await this.backups.probe()) }));
  }
}
