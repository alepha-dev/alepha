import {
  $machineAuth,
  MachineAuth,
  MachineCommandService,
} from "@lore/core/api";
import {
  machineAppSecretSchema,
  machineArtifactSchema,
  machineOutcomeSchema,
  machinePushAppSecretSchema,
  machineRegistriesSchema,
  machineSecretsSchema,
} from "@lore/core/machine";
import { type HostCommand, type MachineCommand } from "@lore/core/schemas";
import { $inject } from "alepha";
import { FileService } from "alepha/api/files";
import { BAY_OWNED_SECRET_KEYS } from "alepha/cli/infra-lib";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";
import { $action, NotFoundError } from "alepha/server";

import { appInstances } from "../entities/appInstances.ts";
import { artifacts } from "../entities/artifacts.ts";
import { deployments } from "../entities/deployments.ts";
import { stackDeployOutcomeSchema } from "../schemas/stackDeployOutcomeSchema.ts";
import { AppSecretService } from "../services/AppSecretService.ts";
import { ArtifactService } from "../services/ArtifactService.ts";
import { StackDeployService } from "../services/StackDeployService.ts";

/**
 * The machine API, its deploy half: what a machine pulls to run a deploy
 * (the bytes, the secret set, the app key, the registry credentials) and
 * what it reports back (the app key it runs on, a stack deploy's outcome).
 *
 * The rules are `HostPullController`'s, on the machine bearer: the copy is
 * resolved from the machine and the command, never from anything the
 * machine sends; one 404 for every refusal past the bearer; nothing pulled
 * is ever logged, cached or audited by value.
 */
export class MachinePullController {
  protected readonly log = $logger();
  protected readonly auth = $inject(MachineAuth);
  protected readonly commands = $inject(MachineCommandService);
  protected readonly files = $inject(FileService);
  protected readonly instances = $repository(appInstances);
  protected readonly deployments = $repository(deployments);
  protected readonly artifacts = $repository(artifacts);
  protected readonly secrets = $inject(AppSecretService);
  protected readonly stackDeploys = $inject(StackDeployService);

  /**
   * The bytes a deploy runs, read with `.fetch()`: `content-length`,
   * `x-artifact-sha256` and `cache-control: no-store` are always set, and
   * no `ETag`, since the digest is the identity.
   */
  machineArtifact = $action({
    use: [$machineAuth()],
    method: "GET",
    path: "/machines/commands/:id/artifact",
    schema: machineArtifactSchema,
    handler: async ({ params, reply }) => {
      const command = this.asHostCommand(await this.command(params.id));
      if (command.kind === "stack-deploy") {
        const bundle = await this.stackDeploys.bundleFor(command);
        if (!bundle) {
          throw this.refused();
        }
        const stream = await this.files.streamFile(bundle.fileId, {
          bucket: StackDeployService.BUCKET,
        });
        reply.setHeader("content-length", String(bundle.size));
        reply.setHeader("x-artifact-sha256", bundle.sha256);
        reply.setHeader("cache-control", "no-store");
        return stream;
      }
      const named = command.payload.artifact;
      const artifact = named
        ? await this.artifacts.findOne({ where: { id: { eq: named.id } } })
        : undefined;
      if (
        !artifact ||
        artifact.sha256 !== named?.sha256 ||
        !artifact.fileId ||
        artifact.size === undefined
      ) {
        throw this.refused();
      }
      const file = await this.files.streamFile(artifact.fileId, {
        bucket: ArtifactService.BUCKET,
      });
      reply.setHeader("content-length", String(artifact.size));
      reply.setHeader("x-artifact-sha256", artifact.sha256);
      reply.setHeader("cache-control", "no-store");
      return file;
    },
  });

  /**
   * What the copy this command targets runs with. Empty is a legitimate
   * answer; two copies matching is refused, never resolved.
   */
  machineSecrets = $action({
    use: [$machineAuth()],
    method: "GET",
    path: "/machines/commands/:id/secrets",
    schema: machineSecretsSchema,
    handler: async ({ params, reply }) => {
      const command = this.asHostCommand(await this.command(params.id));
      reply.setHeader("cache-control", "no-store");
      if (command.kind === "stack-deploy") {
        const set = await this.stackDeploys.variablesFor(command);
        if (!set) throw this.refused();
        return set;
      }
      if (command.kind === "deploy" && command.payload.instanceId) {
        const set = await this.stackDeploys.memberSecretsFor(command);
        if (!set) throw this.refused();
        return set;
      }
      const instanceId = await this.copyOf(command);
      if (!instanceId) {
        return {};
      }
      return await this.secrets.open(instanceId, {
        except: BAY_OWNED_SECRET_KEYS,
      });
    },
  });

  /**
   * The hash of the `APP_SECRET` Lore holds for the copy a `deploy`
   * deploys, and the key itself only with `?value=1`.
   */
  machineAppSecret = $action({
    use: [$machineAuth()],
    method: "GET",
    path: "/machines/commands/:id/app-secret",
    schema: machineAppSecretSchema,
    handler: async ({ params, query, reply }) => {
      const command = this.asHostCommand(await this.command(params.id));
      reply.setHeader("cache-control", "no-store");
      if (command.kind !== "deploy") {
        throw this.refused();
      }
      const instanceId = await this.deployedCopy(command);
      const key = instanceId
        ? await this.secrets.openGenerated(instanceId)
        : undefined;
      if (!key) {
        return {};
      }
      const sha256 = await this.sha256(key);
      return query.value === "1" ? { sha256, value: key } : { sha256 };
    },
  });

  /**
   * The key the machine runs the copy on, escrowed sealed.
   */
  machinePushAppSecret = $action({
    use: [$machineAuth()],
    method: "PUT",
    path: "/machines/commands/:id/app-secret",
    schema: machinePushAppSecretSchema,
    handler: async ({ params, body }) => {
      const command = this.asHostCommand(await this.command(params.id));
      if (command.kind !== "deploy") {
        throw this.refused();
      }
      const instanceId = await this.deployedCopy(command);
      if (!instanceId) {
        throw this.refused();
      }
      const result = await this.secrets.escrow(instanceId, body.value);
      if (result.replaced) {
        await this.stackDeploys.noteOnDeploy(
          command,
          "Lore held another APP_SECRET for this copy and now holds the one the machine runs on.",
        );
      }
      return result;
    },
  });

  machineRegistries = $action({
    use: [$machineAuth()],
    method: "GET",
    path: "/machines/commands/:id/registries",
    schema: machineRegistriesSchema,
    handler: async ({ params, reply }) => {
      const command = this.asHostCommand(await this.command(params.id));
      reply.setHeader("cache-control", "no-store");
      const credentials = await this.stackDeploys.registriesFor(command);
      if (!credentials) {
        throw this.refused();
      }
      return credentials;
    },
  });

  machineOutcome = $action({
    use: [$machineAuth()],
    method: "POST",
    path: "/machines/commands/:id/outcome",
    schema: machineOutcomeSchema,
    handler: async ({ params, body }) => {
      const command = this.asHostCommand(await this.command(params.id));
      const outcome = stackDeployOutcomeSchema.safeParse(body);
      if (
        !outcome.success ||
        !(await this.stackDeploys.recordOutcome(command, outcome.data))
      ) {
        throw this.refused();
      }
      return { stored: true };
    },
  });

  protected async command(id: string): Promise<MachineCommand> {
    const command = await this.commands.openFor(this.auth.current().id, id);
    if (!command) {
      throw this.refused();
    }
    return command;
  }

  /**
   * The command as the stack and secret services read it. They read its
   * id, kind and payload only; `hostId` carries the machine id, so no
   * lookup by host can match a host row by accident.
   */
  protected asHostCommand(command: MachineCommand): HostCommand {
    const { machineId, ...rest } = command;
    return { ...rest, hostId: machineId };
  }

  /**
   * The copy a plain `deploy` (or `restart`, `logs`) is for on this machine
   * (#Q5091). A `deploy` is the deployment row Lore wrote with the command,
   * so the copy is the one that was deployed, whatever was pointed at the
   * machine since. Any other command names the copy by the name it runs
   * under (`<project>-<app>-<env>`, its stored `resourceName`), never by
   * `(app, environment)` alone: two projects' `api/production` share those
   * on one machine. Undefined when none; two is refused.
   */
  protected async copyOf(
    command: HostCommand,
    machineId: string = this.auth.current().id,
  ): Promise<string | undefined> {
    if (command.kind === "deploy") {
      const [row] = await this.deployments.findMany({
        where: { commandId: { eq: command.id } },
        limit: 1,
      });
      if (row) {
        const copy = await this.instances.findById(row.instanceId);
        return copy?.id;
      }
    }
    const { app, environment, project } = command.payload;
    const name = project
      ? `${project}-${app}-${environment}`
      : `${app}-${environment}`;
    const matches = await this.instances.findMany({
      where: {
        machineId: { eq: machineId },
        app: { eq: app },
        env: { eq: environment },
        resourceName: { eq: name },
      },
    });
    if (matches.length > 1) {
      throw this.refused();
    }
    return matches[0]?.id;
  }

  protected async deployedCopy(
    command: HostCommand,
  ): Promise<string | undefined> {
    if (command.payload.instanceId) {
      const member = await this.stackDeploys.memberInstanceFor(command);
      if (!member) throw this.refused();
      return member;
    }
    return await this.copyOf(command);
  }

  protected async sha256(value: string): Promise<string> {
    const hash = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(value),
    );
    return Array.from(new Uint8Array(hash))
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  }

  protected refused(): NotFoundError {
    return new NotFoundError("No such command");
  }
}
