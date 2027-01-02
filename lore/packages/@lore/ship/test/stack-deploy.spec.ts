import { readFileSync } from "node:fs";
import { join } from "node:path";

import { MachineCommandService, MachineCommandTransport } from "@lore/core/api";
import {
  machineCommandFrameSchema,
  machineStackDeployPayloadSchema,
} from "@lore/core/machine";
import { type Alepha, AlephaError, RuntimeViolationRecorder } from "alepha";
import { ServerProvider } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  AppController,
  AppRedeployService,
  AppSecretService,
  RegistryCredentialController,
  StackController,
  StackDeployController,
  StackVariableController,
} from "../src/api/index.ts";
import { StackDeployService } from "../src/api/services/StackDeployService.ts";
import { stackDeployOutcomeSchema } from "../src/schemas/index.ts";
import {
  bootStackSpec,
  createEnvironment,
  createInstance,
  createStack,
  enrolledMachine,
  stackWorld,
  type StackWorld,
} from "./support/stackWorld.ts";

/**
 * Stack deploys to a machine over its link (#Q2694, #Q4953).
 *
 * `test/fixtures/bay/wire-v2/` holds the stack wire files: the payload Lore
 * queues names the fields of `command-stack-deploy.json`, and what the machine
 * uploads is `outcome-stack-deploy.json`.
 */
const wire = (name: string) =>
  JSON.parse(
    readFileSync(
      join(import.meta.dirname, "fixtures/bay/wire-v2", name),
      "utf8",
    ),
  );

const umami = readFileSync(
  join(
    import.meta.dirname,
    "fixtures/bay/compose/accepted/app-stack/compose.yml",
  ),
  "utf8",
);

describe("stack deploys", () => {
  let alepha: Alepha;

  beforeEach(async () => {
    alepha = await bootStackSpec((a) => {
      a.inject(RuntimeViolationRecorder);
    });
  });

  afterEach(async () => {
    await alepha.stop();
  });

  /**
   * An enrolled machine lent to the project, a stack on it with a production
   * environment, a route, its variables, a registry credential and one
   * revision.
   */
  const arrange = async (
    options: { apps?: boolean; variables?: boolean } = {},
  ) => {
    const w = await stackWorld(alepha);
    const { machine, secret } = await enrolledMachine(alepha, w, {
      apps: options.apps,
    });
    const stack = await createStack(alepha, w, {
      name: "shop",
      machineId: machine.id,
    });
    const env = await createEnvironment(alepha, w, stack.id, {
      env: "production",
      baseDomain: "shop.example.test",
    });
    const params = {
      projectId: w.project.id,
      stackId: stack.id,
      environmentId: env.id,
    };
    await alepha
      .inject(StackController)
      .addStackRoute.fetch(
        { params, body: { service: "api", domain: "api.example.test" } },
        { user: w.user },
      );
    if (options.variables ?? true) {
      await alepha.inject(StackVariableController).setStackVariable.fetch(
        {
          params,
          body: { key: "DB_PASSWORD", value: "production-db-password" },
        },
        { user: w.user },
      );
    }
    await alepha
      .inject(RegistryCredentialController)
      .setRegistryCredential.fetch(
        {
          params: { projectId: w.project.id },
          body: {
            host: "harbor.corp.test",
            username: "ci",
            secret: "registry-token",
          },
        },
        { user: w.user },
      );
    const revision = await upload(w, stack.id, umami);
    return {
      w,
      machineId: machine.id,
      secret,
      stack,
      env,
      params,
      revision,
    };
  };

  const upload = async (w: StackWorld, stackId: string, text: string) =>
    (
      await alepha.inject(StackController).uploadStackRevision.fetch(
        {
          params: { projectId: w.project.id, stackId },
          body: { file: new File([text], "compose.yml") },
        },
        { user: w.user },
      )
    ).data;

  const deploy = (w: StackWorld, params: object, revision?: number) =>
    alepha
      .inject(StackDeployController)
      .deployStackEnvironment.fetch({ params, body: { revision } } as never, {
        user: w.user,
      });

  const pull = async (
    secret: string,
    commandId: string,
    what: string,
    init: { method?: string; body?: string } = {},
  ) => {
    const base = alepha.inject(ServerProvider).hostname;
    const headers: Record<string, string> = {
      authorization: `Bearer ${secret}`,
    };
    if (init.body) {
      headers["content-type"] = "application/json";
    }
    return await fetch(`${base}/api/machines/commands/${commandId}/${what}`, {
      method: init.method ?? "GET",
      body: init.body,
      headers,
    });
  };

  const running = async (w: StackWorld, commandId: string) => {
    await w.rows.commands.updateById(commandId, { status: "running" });
  };

  describe("dispatch", () => {
    it("queues one stack-deploy whose payload has the shape of the wire fixture", async ({
      expect,
    }) => {
      const { w, params, revision } = await arrange();
      const deployed = (await deploy(w, params)).data;
      const command = await w.rows.commands.getOne({
        where: { id: { eq: deployed.commandId } },
      });
      const frame = alepha.inject(MachineCommandService).frameOf(command);
      expect(machineCommandFrameSchema.parse(frame).kind).toBe("stack-deploy");

      const {
        type: _type,
        id: _id,
        kind: _kind,
        ...fields
      } = wire("command-stack-deploy.json");
      const { project, ...payload } = frame.payload;
      expect(Object.keys(payload).sort()).toEqual(Object.keys(fields).sort());
      expect(project).toBe(w.project.slug);
      expect(machineStackDeployPayloadSchema.parse(frame.payload).stack).toBe(
        "shop",
      );
      expect(frame.kind).toBe("stack-deploy");
      expect(frame.payload).toMatchObject({
        app: "",
        stack: "shop",
        environment: "production",
        artifact: {
          id: revision.id,
          sha256: revision.sha256,
          size: revision.size,
        },
        routes: [{ service: "api", domain: "api.example.test" }],
        baseDomain: "shop.example.test",
      });
      expect(JSON.stringify(command.payload)).not.toContain(
        "production-db-password",
      );
      expect(deployed).toMatchObject({ status: "queued", revision: 1 });
    });

    it("refuses before anything is queued while the machine does not run apps, or a variable is unset", async ({
      expect,
    }) => {
      const off = await arrange({ apps: false });
      await expect(deploy(off.w, off.params)).rejects.toThrow(
        "does not run apps",
      );
      const unset = await arrange({ variables: false });
      await expect(deploy(unset.w, unset.params)).rejects.toThrow(
        "has no value for DB_PASSWORD",
      );
      expect(await off.w.rows.commands.findMany({})).toEqual([]);
    });
  });

  describe("what the machine pulls, by command id", () => {
    it("gets its bundle, its environment's variables and its project's registry credentials", async ({
      expect,
    }) => {
      const { w, secret, params, revision } = await arrange();
      const deployed = (await deploy(w, params)).data;
      await running(w, deployed.commandId);

      const bundle = await pull(secret, deployed.commandId, "artifact");
      expect(bundle.status).toBe(200);
      expect(bundle.headers.get("x-artifact-sha256")).toBe(revision.sha256);
      const bytes = new Uint8Array(await bundle.arrayBuffer());
      const digest = [
        ...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
      ]
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
      expect(digest).toBe(revision.sha256);

      expect(
        await (await pull(secret, deployed.commandId, "secrets")).json(),
      ).toEqual({
        DB_PASSWORD: "production-db-password",
      });
      const registries = await (
        await pull(secret, deployed.commandId, "registries")
      ).json();
      expect(registries).toEqual([
        {
          host: "harbor.corp.test",
          username: "ci",
          password: "registry-token",
        },
      ]);
      expect(wire("registries.json")[0]).toMatchObject({
        host: expect.any(String),
        username: expect.any(String),
      });
    });

    it("answers no registry credential to a command that is not a stack deploy", async ({
      expect,
    }) => {
      const { w, machineId, secret } = await arrange();
      const machine = await w.rows.machines.getById(machineId);
      const restart = await alepha
        .inject(MachineCommandService)
        .enqueue(machine, {
          kind: "restart",
          payload: { app: "api", environment: "production" },
        });
      await running(w, restart.id);
      expect((await pull(secret, restart.id, "registries")).status).toBe(404);
    });
  });

  describe("the deploy log", () => {
    it("records Bay's outcome, follows the command to success, and sets the environment's revision", async ({
      expect,
    }) => {
      const { w, machineId, secret, params, env, revision } = await arrange();
      const deployed = (await deploy(w, params)).data;
      await running(w, deployed.commandId);
      const outcome = wire("outcome-stack-deploy.json");
      expect(stackDeployOutcomeSchema.parse(outcome).revision).toBe(2);
      const stored = await pull(secret, deployed.commandId, "outcome", {
        method: "POST",
        body: JSON.stringify(outcome),
      });
      expect(stored.status).toBe(200);
      await alepha.inject(MachineCommandService).ack(machineId, {
        type: "ack",
        id: deployed.commandId,
        status: "done",
      } as never);

      const log = (
        await alepha
          .inject(StackDeployController)
          .listStackDeployments.fetch({ params }, { user: w.user })
      ).data;
      expect(log.items[0]).toMatchObject({ status: "succeeded", revision: 1 });
      expect(JSON.parse(log.items[0].plan ?? "{}").changed).toEqual(["umami"]);
      expect(
        JSON.parse(log.items[0].services ?? "[]").map(
          (s: { service: string }) => s.service,
        ),
      ).toEqual(["db", "umami"]);
      expect((await w.rows.environments.findById(env.id))?.revision).toBe(1);
      expect(
        (await w.rows.revisions.findById(revision.id))?.digests?.db,
      ).toContain("@sha256:");
    });

    it("reads a failed command as a failed deploy, with the machine's reason", async ({
      expect,
    }) => {
      const { w, machineId, params } = await arrange();
      const deployed = (await deploy(w, params)).data;
      await alepha.inject(MachineCommandService).ack(machineId, {
        type: "ack",
        id: deployed.commandId,
        status: "failed",
        reason: "image not found",
      } as never);
      const log = (
        await alepha
          .inject(StackDeployController)
          .listStackDeployments.fetch({ params }, { user: w.user })
      ).data;
      expect(log.items[0]).toMatchObject({
        status: "failed",
        error: "image not found",
      });
    });
  });

  describe("rollback", () => {
    it("deploys an earlier revision's bundle again", async ({ expect }) => {
      const { w, stack, params, revision } = await arrange();
      await upload(
        w,
        stack.id,
        umami.replace("redis:${REDIS_TAG:-7-alpine}", "redis:8-alpine"),
      );
      await deploy(w, params);
      const rolled = (
        await alepha
          .inject(StackDeployController)
          .rollbackStackEnvironment.fetch(
            { params, body: { revision: 1 } },
            { user: w.user },
          )
      ).data;
      const command = await w.rows.commands.getOne({
        where: { id: { eq: rolled.commandId } },
      });
      expect(rolled.revision).toBe(1);
      expect(command.payload.artifact?.id).toBe(revision.id);
    });
  });

  describe("a copy that is one of the stack's services", () => {
    /**
     * `cache/production` names the fixture's `cache` service in the stack
     * environment `production`, with no target of its own: paired. `web` names
     * no service, `cache/staging` another environment: neither is.
     */
    const pairedCopy = async (w: StackWorld) => {
      const create = (app: string, env: string) =>
        alepha
          .inject(AppController)
          .createApp.fetch(
            { params: { projectId: w.project.id }, body: { app, env } },
            { user: w.user },
          );
      const copy = (await create("cache", "production")).data;
      await create("web", "production");
      await create("cache", "staging");
      await alepha.inject(AppController).updateApp.fetch(
        {
          params: { projectId: w.project.id, app: "cache", env: "production" },
          body: { personaMode: "agents", confirmProduction: true },
        },
        { user: w.user },
      );
      return copy;
    };

    it("deploys it with the stack: a deploy row on the same command, its managed rows suffixed with the service", async ({
      expect,
    }) => {
      const { w, machineId, secret, params } = await arrange();
      const copy = await pairedCopy(w);
      const deployed = (await deploy(w, params)).data;

      const rows = await w.rows.deployments.findMany({
        where: { commandId: { eq: deployed.commandId } },
      });
      expect(rows).toEqual([
        expect.objectContaining({
          instanceId: copy.id,
          app: "cache",
          tag: "shop@r1",
          status: "queued",
          personaMode: "agents",
        }),
      ]);

      await running(w, deployed.commandId);
      const variables = await (
        await pull(secret, deployed.commandId, "secrets")
      ).json();
      const key = await alepha
        .inject(AppSecretService)
        .openManaged(copy.id, "TEST_ACCOUNTS_KEY");
      expect(key).toMatch(/^.{32,}$/);
      expect(variables).toEqual({
        DB_PASSWORD: "production-db-password",
        TEST_ACCOUNTS_KEY_CACHE: key,
      });

      await alepha.inject(MachineCommandService).ack(machineId, {
        type: "ack",
        id: deployed.commandId,
        status: "done",
      } as never);
      const [row] = await w.rows.deployments.findMany({
        where: { commandId: { eq: deployed.commandId } },
      });
      expect(row).toMatchObject({ status: "succeeded" });
    });

    describe("the commit it runs (#Q6510)", () => {
      const digestA = "a1".repeat(32);
      const digestB = "b2".repeat(32);
      const commitA = "1a".repeat(20);
      const commitB = "2b".repeat(20);

      const pushImage = (
        w: StackWorld,
        image: { sha256: string; commitSha?: string; reference?: string },
      ) =>
        w.rows.artifacts.create({
          projectId: w.project.id,
          app: "cache",
          tag: `t-${crypto.randomUUID().slice(0, 8)}`,
          runtime: "bun",
          format: "image",
          size: 1,
          reference: "registry.example.test/cache:latest",
          dirty: false,
          ...image,
        });

      /**
       * One stack deploy from the button to the machine's final ack, its
       * outcome pinning `digests`. Answers the paired copies' rows by app.
       */
      const ship = async (
        world: Awaited<ReturnType<typeof arrange>>,
        digests: Record<string, string>,
        revision?: number,
      ) => {
        const { w, machineId, secret, params } = world;
        const { commandId } = (await deploy(w, params, revision)).data;
        await running(w, commandId);
        const stored = await pull(secret, commandId, "outcome", {
          method: "POST",
          body: JSON.stringify({
            ...wire("outcome-stack-deploy.json"),
            members: Object.keys(digests).map((service) => ({
              service,
              kind: "service",
            })),
            digests,
          }),
        });
        if (!stored.ok) {
          throw new AlephaError(`Outcome refused: ${stored.status}`);
        }
        await alepha.inject(MachineCommandService).ack(machineId, {
          type: "ack",
          id: commandId,
          status: "done",
        } as never);
        const rows = await w.rows.deployments.findMany({
          where: { commandId: { eq: commandId } },
        });
        return new Map(rows.map((row) => [row.app, row]));
      };

      it("is the one of the pushed image the machine pinned, each copy its own", async ({
        expect,
      }) => {
        const world = await arrange();
        await pairedCopy(world.w);
        await createInstance(alepha, world.w, "db", "production");
        await pushImage(world.w, {
          sha256: digestA,
          commitSha: commitA.toUpperCase(),
        });
        await pushImage(world.w, { sha256: digestB, commitSha: commitB });
        // The newest build of the app, which this deploy does not run.
        await pushImage(world.w, {
          sha256: "c3".repeat(32),
          commitSha: "3c".repeat(20),
        });
        const violations = alepha.inject(RuntimeViolationRecorder);
        violations.clear();
        const rows = await ship(world, {
          cache: `redis:7-alpine@sha256:${digestA}`,
          db: `postgres:17-alpine@sha256:${digestB}`,
        });
        violations.expectNone();
        expect(rows.get("cache")).toMatchObject({
          status: "succeeded",
          commitSha: commitA,
          dirty: false,
        });
        expect(rows.get("db")).toMatchObject({ commitSha: commitB });
      });

      it("stays empty when nothing says which commit the image comes from", async ({
        expect,
      }) => {
        const world = await arrange();
        await pairedCopy(world.w);
        await pushImage(world.w, { sha256: digestA, commitSha: commitA });
        await pushImage(world.w, { sha256: digestB });
        const commitOf = async (ref: string) =>
          (await ship(world, { cache: ref })).get("cache")?.commitSha;
        // An image Lore was never told about, one pushed with no commit, one
        // the machine built itself, and one pushed under two commits.
        expect(await commitOf(`redis@sha256:${"d4".repeat(32)}`)).toBe(
          undefined,
        );
        expect(await commitOf(`redis@sha256:${digestB}`)).toBe(undefined);
        expect(await commitOf(`sha256:${digestA}`)).toBe(undefined);
        await pushImage(world.w, { sha256: digestA, commitSha: commitB });
        expect(await commitOf(`redis@sha256:${digestA}`)).toBe(undefined);
      });

      it("takes the image the Compose file names when two commits pushed the same one", async ({
        expect,
      }) => {
        const world = await arrange();
        await pairedCopy(world.w);
        await upload(
          world.w,
          world.stack.id,
          umami.replace(
            "redis:${REDIS_TAG:-7-alpine}",
            "registry.example.test/cache:2",
          ),
        );
        await pushImage(world.w, { sha256: digestA, commitSha: commitA });
        await pushImage(world.w, {
          sha256: digestA,
          commitSha: commitB,
          reference: "registry.example.test/cache:2",
        });
        const rows = await ship(world, {
          cache: `registry.example.test/cache:2@sha256:${digestA}`,
        });
        expect(rows.get("cache")?.commitSha).toBe(commitB);
      });

      it("is the earlier one after a rollback, though the pushed tag has moved", async ({
        expect,
      }) => {
        const world = await arrange();
        const { w } = world;
        await pairedCopy(w);
        const pushed = await pushImage(w, {
          sha256: digestA,
          commitSha: commitA,
        });
        await ship(world, { cache: `redis@sha256:${digestA}` });
        await upload(
          w,
          world.stack.id,
          umami.replace("redis:${REDIS_TAG:-7-alpine}", "redis:8-alpine"),
        );
        // `latest` is replaced in place: no row names the first image now.
        await w.rows.artifacts.updateById(pushed.id, {
          sha256: digestB,
          commitSha: commitB,
        });
        const second = await ship(world, { cache: `redis@sha256:${digestB}` });
        expect(second.get("cache")?.commitSha).toBe(commitB);

        const rolled = await ship(
          world,
          { cache: `redis@sha256:${digestA}` },
          1,
        );
        expect(rolled.get("cache")).toMatchObject({
          tag: "shop@r1",
          commitSha: commitA,
          dirty: false,
        });
      });
    });

    it("answers the secrets a machine pulls the moment it is sent the frame, before the deploy call returns (#Q5261)", async ({
      expect,
    }) => {
      const { w, secret, params } = await arrange();
      await pairedCopy(w);
      // A machine that already holds the revision's bundle skips the
      // artifact pull and asks for the secrets as soon as the frame lands:
      // here, inside the push, before enqueue writes anything else.
      const transport = alepha.inject(MachineCommandTransport);
      const pulled: Array<{ status: number; body: Record<string, string> }> =
        [];
      transport.push = async (_machine, frame) => {
        const id = (frame as { id: string }).id;
        const answer = await pull(secret, id, "secrets");
        pulled.push({ status: answer.status, body: await answer.json() });
        const registries = await pull(secret, id, "registries");
        pulled.push({ status: registries.status, body: {} });
        return true;
      };

      const deployed = await deploy(w, params);

      expect(deployed.status).toBe(200);
      expect(pulled.map((p) => p.status)).toEqual([200, 200]);
      expect(pulled[0]!.body).toMatchObject({
        DB_PASSWORD: "production-db-password",
      });
      expect(pulled[0]!.body.TEST_ACCOUNTS_KEY_CACHE).toMatch(/^.{32,}$/);
      const command = await w.rows.commands.getOne({
        where: { id: { eq: deployed.data.commandId } },
      });
      expect(command).toMatchObject({ status: "sent" });
    });

    it("redeploys the stack environment's revision when the copy's environment changes", async ({
      expect,
    }) => {
      const { w, machineId, params } = await arrange();
      const copy = await pairedCopy(w);
      const first = (await deploy(w, params)).data;
      await alepha.inject(MachineCommandService).ack(machineId, {
        type: "ack",
        id: first.commandId,
        status: "done",
      } as never);

      const redeploys = alepha.inject(AppRedeployService);
      await redeploys.schedule(copy, "personas updated");
      const due = await w.rows.instances.getOne({
        where: { id: { eq: copy.id } },
      });
      expect(await redeploys.runOne(due)).toBe(true);

      const rows = await w.rows.deployments.findMany({
        where: { instanceId: { eq: copy.id } },
        orderBy: [{ column: "createdAt", direction: "desc" }],
      });
      expect(rows).toHaveLength(2);
      expect(rows[0]!.commandId).not.toBe(first.commandId);
      expect(rows[0]!.log[0]!.text).toContain("personas updated");
      const command = await w.rows.commands.getOne({
        where: { id: { eq: rows[0]!.commandId! } },
      });
      expect(command).toMatchObject({ kind: "stack-deploy" });
      expect(command.payload.artifact?.id).toBe(first.revisionId);
    });

    it("clears the copy's blocked redeploy once the stack's deploy ends well, never when it fails (#Q6923)", async ({
      expect,
    }) => {
      const { w, machineId, params } = await arrange();
      const copy = await pairedCopy(w);
      await w.rows.instances.updateById(copy.id, {
        redeployDueAt: null,
        redeployReason: "protection changed",
        redeployError: "The machine is no longer lent to this project.",
      } as never);
      const shipped = async (status: "done" | "failed") => {
        const { commandId } = (await deploy(w, params)).data;
        await alepha
          .inject(MachineCommandService)
          .ack(machineId, { type: "ack", id: commandId, status } as never);
        return await w.rows.instances.getById(copy.id);
      };

      expect(await shipped("failed")).toMatchObject({
        redeployReason: "protection changed",
        redeployError: "The machine is no longer lent to this project.",
      });
      const live = await shipped("done");
      expect(live.redeployReason ?? null).toBeNull();
      expect(live.redeployError ?? null).toBeNull();
    });

    it("leaves a copy that names no service, or of another environment, alone", async ({
      expect,
    }) => {
      const { w, params } = await arrange();
      await pairedCopy(w);
      const deployed = (await deploy(w, params)).data;
      const rows = await w.rows.deployments.findMany({});
      expect(
        rows.map((r) => `${r.app}:${r.commandId === deployed.commandId}`),
      ).toEqual(["cache:true"]);
      expect(StackDeployService.variableSuffix("edge-api.v2")).toBe(
        "EDGE_API_V2",
      );
    });

    it("pulls managed secrets for 3+ paired copies in one query under RuntimeViolationRecorder.expectNone() (#Q5414)", async ({
      expect,
    }) => {
      const { w, secret, stack, params } = await arrange();
      await upload(
        w,
        stack.id,
        umami.replace(
          "\nvolumes:",
          "\n  worker:\n    image: redis:7-alpine\nvolumes:",
        ),
      );

      const createPaired = async (app: string) => {
        const created = (
          await alepha.inject(AppController).createApp.fetch(
            {
              params: { projectId: w.project.id },
              body: { app, env: "production" },
            },
            { user: w.user },
          )
        ).data;
        await alepha.inject(AppController).updateApp.fetch(
          {
            params: { projectId: w.project.id, app, env: "production" },
            body: { personaMode: "agents", confirmProduction: true },
          },
          { user: w.user },
        );
        return created;
      };

      const dbCopy = await createPaired("db");
      const cacheCopy = await createPaired("cache");
      const workerCopy = await createPaired("worker");

      // A user-typed secret on a paired copy must never leak through
      // openManagedMany.
      await alepha.inject(AppSecretService).set({
        instanceId: cacheCopy.id,
        key: "CUSTOM_USER_SECRET",
        value: "never-leaked",
      });

      const deployed = (await deploy(w, params)).data;
      await running(w, deployed.commandId);

      const violations = alepha.inject(RuntimeViolationRecorder);
      violations.clear();

      const res = await pull(secret, deployed.commandId, "secrets");
      expect(res.status).toBe(200);
      const variables = await res.json();
      violations.expectNone();

      const secrets = alepha.inject(AppSecretService);
      const dbKey = await secrets.openManaged(dbCopy.id, "TEST_ACCOUNTS_KEY");
      const cacheKey = await secrets.openManaged(
        cacheCopy.id,
        "TEST_ACCOUNTS_KEY",
      );
      const workerKey = await secrets.openManaged(
        workerCopy.id,
        "TEST_ACCOUNTS_KEY",
      );
      expect(variables).toEqual({
        DB_PASSWORD: "production-db-password",
        TEST_ACCOUNTS_KEY_DB: dbKey,
        TEST_ACCOUNTS_KEY_CACHE: cacheKey,
        TEST_ACCOUNTS_KEY_WORKER: workerKey,
      });
    });
  });
});
