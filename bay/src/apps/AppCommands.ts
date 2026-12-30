import { createHash } from "node:crypto";
import { join } from "node:path";

import {
  machineAppDeployPayloadSchema,
  machineAppLogsPayloadSchema,
  machineAppPayloadSchema,
  machineAppScalePayloadSchema,
} from "@lore/core/machine";
import { $hook, $inject, AlephaError } from "alepha";
import { $logger } from "alepha/logger";

import { ConfigStore } from "../config/ConfigStore.ts";
import { ControlServer } from "../control/ControlServer.ts";
import { ControlRefusal, DeployFailure } from "../errors/BayErrors.ts";
import {
  isBayOwned,
  loadEnvFile,
  parseAssignments,
} from "../helpers/appEnv.ts";
import { LoreCommands } from "../link/LoreCommands.ts";
import { type CommandContext, MachineLink } from "../link/MachineLink.ts";
import { AppDeployer } from "./AppDeployer.ts";
import { AppLogReader } from "./AppLogReader.ts";
import { Apps, type DeployInput } from "./Apps.ts";
import { type AppVolume, AppStore } from "./AppStore.ts";

/**
 * Control-socket routes (`/v1/apps*`) and Lore link command handlers
 * (`deploy`, `start`, `stop`, `restart`, `remove`, `scale`, `logs`) for apps.
 */
export class AppCommands {
  protected readonly log = $logger();
  protected readonly config = $inject(ConfigStore);
  protected readonly control = $inject(ControlServer);
  protected readonly link = $inject(MachineLink);
  protected readonly lore = $inject(LoreCommands);
  protected readonly apps = $inject(Apps);

  protected readonly onConfigure = $hook({
    on: "configure",
    handler: () => {
      this.registerCommands();
      this.registerRoutes();
    },
  });

  /** `<project>-<app>`, or `<app>` with no project. */
  public static instanceName(payload: {
    app: string;
    project?: string;
    stack?: string;
    service?: string;
  }): string {
    return payload.stack && payload.service
      ? `${payload.stack}.${payload.service}`
      : payload.app.includes(".")
        ? payload.app
        : payload.project
          ? `${payload.project}-${payload.app}`
          : payload.app;
  }

  protected async deployCommand(
    id: string,
    payload: unknown,
    context: CommandContext,
  ): Promise<void> {
    const cmd = machineAppDeployPayloadSchema.parse(payload);
    const name = AppCommands.instanceName(cmd);
    const key = AppStore.appKey(name, cmd.environment);
    const artifact = await this.apps.pullArtifact(
      id,
      cmd.artifact.sha256,
      context,
    );
    context.ack("running", { step: "deploying" });
    const secrets = await context.api.machineSecrets({ params: { id } });
    const instance = AppDeployer.instanceDir(
      this.apps.rootDir,
      name,
      cmd.environment,
    );
    const current = loadEnvFile(join(instance, ".env")).APP_SECRET;
    const lore = await context.api.machineAppSecret({
      params: { id },
      query: current ? {} : { value: "1" },
    });
    const outcome = await this.apps.deploy({
      artifact,
      name,
      env: cmd.environment,
      domains: cmd.domains,
      slice: cmd.runtime,
      secrets: Object.fromEntries(
        Object.entries(secrets).filter(([k]) => !isBayOwned(k)),
      ),
      appSecretCandidate: current ? undefined : lore.value,
      backupPolicy: cmd.backupPolicy,
      replicas: cmd.replicas,
    });
    const running = loadEnvFile(join(instance, ".env")).APP_SECRET;
    if (running && !outcome.result.app.static) {
      const sha = createHash("sha256").update(running).digest("hex");
      if (sha !== lore.sha256) {
        await context.api
          .machinePushAppSecret({ params: { id }, body: { value: running } })
          .catch((error) =>
            this.log.warn("Could not escrow the APP_SECRET with Lore", {
              app: key,
              error,
            }),
          );
      }
    }
    this.lore.pruneArtifacts(this.apps.rootDir);
    await this.apps.finish(id, context, {
      status: "done",
      release: outcome.result.release,
      previous: outcome.result.previous,
      url: outcome.url,
      warning:
        [outcome.warning, outcome.database?.warning]
          .filter(Boolean)
          .join("; ") || undefined,
      appSecretSource: outcome.result.secretSource,
      image: outcome.image,
      running: true,
    });
  }

  protected registerCommands(): void {
    const handle = (
      kind: string,
      run: (
        id: string,
        payload: unknown,
        context: CommandContext,
      ) => Promise<void>,
    ) => {
      const runCommand = async (
        command: { id: string; payload: unknown },
        context: CommandContext,
      ): Promise<void> => {
        try {
          this.apps.inFlight.refuseIfClosed();
          if (!this.config.current.apps.enabled)
            throw new AlephaError(
              "this machine does not run apps (apps:enabled is off)",
            );
          await run(command.id, command.payload, context);
        } catch (error) {
          const detail = error instanceof DeployFailure ? error.data : {};
          await this.apps.finish(command.id, context, {
            status: "failed",
            reason: (error as Error).message.slice(0, 2000),
            ...detail,
          });
        }
      };
      this.link.handle(
        kind,
        (command, context) =>
          this.apps.inFlight.run(() => runCommand(command, context)),
        { ledgered: kind === "deploy" },
      );
    };
    const keyOf = (payload: unknown) => {
      const cmd = machineAppPayloadSchema.parse(payload);
      return AppStore.appKey(AppCommands.instanceName(cmd), cmd.environment);
    };
    handle("deploy", (id, payload, context) =>
      this.deployCommand(id, payload, context),
    );
    for (const kind of ["start", "stop", "restart", "remove"] as const) {
      handle(kind, async (id, payload, context) => {
        await this.apps[kind](keyOf(payload));
        await this.apps.finish(id, context, { status: "done" });
      });
    }
    handle("scale", async (id, payload, context) => {
      const cmd = machineAppScalePayloadSchema.parse(payload);
      const { from, to } = await this.apps.scale(
        AppStore.appKey(AppCommands.instanceName(cmd), cmd.environment),
        cmd.replicas,
      );
      await this.apps.finish(id, context, {
        status: "done",
        scale: { from, to },
      });
    });
    handle("logs", async (id, payload, context) => {
      const cmd = machineAppLogsPayloadSchema.parse(payload);
      const grep = cmd.logs?.grep
        ? AppLogReader.compileLogGrep(cmd.logs.grep)
        : undefined;
      const lines = await this.apps.logs(
        AppStore.appKey(AppCommands.instanceName(cmd), cmd.environment),
        cmd.lines ?? cmd.logs?.lines ?? 200,
        cmd.logs?.replica ?? "all",
        { grep, sinceSeconds: cmd.logs?.sinceSeconds },
      );
      await this.apps.finish(id, context, AppLogReader.fitLogsAnswer(lines));
    });
  }

  protected registerRoutes(): void {
    const keyOf = (body: unknown): string => {
      const key = (body as { key?: unknown })?.key;
      if (typeof key !== "string" || !key.includes("/"))
        throw new ControlRefusal("an app is named <name>/<env>");
      return key;
    };
    const refusing = <T>(run: () => Promise<T>): Promise<T> =>
      this.apps.inFlight.run(async () => {
        try {
          this.apps.inFlight.refuseIfClosed();
          return await run();
        } catch (error) {
          if (error instanceof ControlRefusal) throw error;
          throw new ControlRefusal((error as Error).message);
        }
      });
    this.control.route("GET", "/v1/apps", () =>
      refusing(async () => ({ apps: await this.apps.status() })),
    );
    this.control.route("POST", "/v1/apps/status", ({ body }) =>
      refusing(async () => ({ apps: await this.apps.status(keyOf(body)) })),
    );
    this.control.route("POST", "/v1/apps/deploy", ({ body }) =>
      refusing(async () => {
        const input = body as Partial<DeployInput> & {
          secretsText?: string;
          image?: string;
          port?: number;
          healthPath?: string;
          volumes?: Array<string | AppVolume>;
        };
        const secrets = input.secretsText
          ? parseAssignments(input.secretsText)
          : undefined;
        if (typeof input.image === "string") {
          if (typeof input.name !== "string" || typeof input.env !== "string") {
            throw new ControlRefusal("an image deploy takes a name and an env");
          }
          try {
            const app = await this.apps.deployImage({
              name: input.name,
              env: input.env,
              domains: input.domains,
              image: input.image,
              containerPort: Number(input.port),
              healthPath: input.healthPath,
              volumes: input.volumes,
              secrets,
              replicas: input.replicas,
            });
            return {
              key: AppStore.appKey(app.name, app.env),
              release: app.release,
              url: AppStore.domainOf(app)
                ? `https://${AppStore.domainOf(app)}/`
                : undefined,
              image: app.image,
              healthCheck: app.healthCheck,
            };
          } catch (error) {
            if (error instanceof DeployFailure)
              throw new ControlRefusal(
                { status: 502 },
                { message: error.message },
              );
            throw error;
          }
        }
        if (
          typeof input.artifact !== "string" ||
          typeof input.env !== "string"
        ) {
          throw new ControlRefusal("deploy takes an artifact path and an env");
        }
        try {
          const outcome = await this.apps.deploy({
            artifact: input.artifact,
            name: input.name,
            env: input.env,
            domains: input.domains,
            slice: input.slice,
            secrets,
            backupPolicy: input.backupPolicy,
            replicas: input.replicas,
          });
          return {
            key: AppStore.appKey(
              outcome.result.app.name,
              outcome.result.app.env,
            ),
            replicas: AppStore.replicaCountOf(outcome.result.app),
            release: outcome.result.release,
            previous: outcome.result.previous,
            url: outcome.url,
            image: outcome.image,
            warning: outcome.warning,
            secretSource: outcome.result.secretSource,
            pruned: outcome.pruned,
            preDeployBackup: outcome.preDeployBackup,
            database: outcome.database,
          };
        } catch (error) {
          if (error instanceof DeployFailure) {
            throw new ControlRefusal(
              { status: 502 },
              {
                message: `${error.message}${error.data.rolledBackTo ? ` (now on ${error.data.rolledBackTo})` : ""}`,
              },
            );
          }
          throw error;
        }
      }),
    );
    for (const verb of ["start", "stop", "restart", "remove"] as const) {
      this.control.route("POST", `/v1/apps/${verb}`, ({ body }) =>
        refusing(async () => {
          await this.apps[verb](keyOf(body));
          return { ok: true };
        }),
      );
    }
    this.control.route("POST", "/v1/apps/logs", ({ body }) =>
      refusing(async () => {
        const replica = (body as { replica?: unknown })?.replica;
        return {
          lines: await this.apps.logs(
            keyOf(body),
            Number((body as any)?.lines) || 200,
            replica === undefined || replica === "all"
              ? "all"
              : Number(replica),
          ),
        };
      }),
    );
    this.control.route("POST", "/v1/apps/scale", ({ body }) =>
      refusing(async () =>
        this.apps.scale(
          keyOf(body),
          Number((body as { replicas?: unknown }).replicas),
        ),
      ),
    );
    this.control.route("POST", "/v1/apps/env", ({ body }) =>
      refusing(async () => this.apps.env(keyOf(body))),
    );
    this.control.route("POST", "/v1/apps/env/set", ({ body }) =>
      refusing(async () => {
        const b = body as { set?: Record<string, string>; unset?: string[] };
        return {
          changed: await this.apps.setEnv(
            keyOf(body),
            b.set ?? {},
            b.unset ?? [],
          ),
        };
      }),
    );
    this.control.route("POST", "/v1/apps/secret/replace", ({ body }) =>
      refusing(async () => {
        await this.apps.replaceSecret(
          keyOf(body),
          (body as { value?: string }).value,
        );
        return { ok: true };
      }),
    );
    this.control.route("POST", "/v1/apps/harden", ({ body }) =>
      refusing(async () => {
        const app = await this.apps.harden(
          keyOf(body),
          body as Parameters<Apps["harden"]>[1],
        );
        return {
          memoryBytes: app.memoryBytes,
          pidsLimit: app.pidsLimit,
          relaxed: app.relaxed ?? [],
        };
      }),
    );
    this.control.route("GET", "/v1/runtimes", () => ({
      runtimes: this.apps.runtimes(),
    }));
    this.control.route("POST", "/v1/runtimes/pull", () =>
      refusing(async () => ({ pulled: await this.apps.pullRuntimes() })),
    );
  }
}
