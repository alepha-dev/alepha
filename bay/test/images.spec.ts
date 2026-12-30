import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Alepha } from "alepha";

import { Apps } from "../src/apps/Apps.ts";
import { AppStore } from "../src/apps/AppStore.ts";
import { AppSupervisor } from "../src/apps/AppSupervisor.ts";
import { DockerClient } from "../src/apps/DockerClient.ts";
import { ImagePruner } from "../src/apps/ImagePruner.ts";
import { ConfigStore } from "../src/config/ConfigStore.ts";
import { StateStore } from "../src/config/StateStore.ts";
import { StackStore } from "../src/stacks/StackStore.ts";
import { reachableDocker } from "./fixtures/docker.ts";

const digest = (n: number) => n.toString(16).padStart(64, "0");
const image = (n: number, repo = "registry.example.app/acme") =>
  `${repo}@sha256:${digest(n)}`;

describe("images an app no longer needs", () => {
  let dir: string;
  let n = 0;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "bay-images-"));
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** Bay's image deploys over a Docker that only records what it deletes. */
  const setup = async () => {
    const base = join(dir, String(n++));
    mkdirSync(base, { recursive: true });
    const alepha = Alepha.create();
    await alepha.inject(StateStore).load(join(base, "state.json"));
    const root = join(base, "data");
    const configPath = join(base, "config.json");
    const config = alepha.inject(ConfigStore);
    config.platform = "linux";
    await config.set(configPath, "apps:enabled", true);
    await config.set(configPath, "apps:dataDir", root);
    await config.load(configPath);
    const supervisor = alepha.inject(AppSupervisor);
    const store = alepha.inject(AppStore);
    const stacks = alepha.inject(StackStore);
    const apps = alepha.inject(Apps);
    (apps as unknown as { root?: string }).root = root;
    stacks.use(root);

    const deleted: string[] = [];
    const refuse = new Set<string>();
    const docker = new DockerClient("/nonexistent.sock");
    docker.removeImage = async (ref) => {
      if (refuse.has(ref)) throw new Error("conflict: image is being used");
      deleted.push(ref);
    };
    supervisor.use(root, docker);
    supervisor.prepareRuntime = async () => {};
    supervisor.start = async () => {};
    supervisor.replace = async () => {};
    supervisor.running = async () => true;
    supervisor.watchAndRollback = async () => "held";

    const deploy = (ref: string, name = "acme") =>
      apps.deployImage({
        name,
        env: "production",
        image: ref,
        containerPort: 3000,
        domains: [`${name}.example.app`],
      });
    return {
      apps,
      deploy,
      deleted,
      refuse,
      store,
      stacks,
      supervisor,
      pruner: alepha.inject(ImagePruner),
    };
  };

  it("keeps the running image and the two before it, and deletes older ones", async () => {
    const { deploy, deleted, store } = await setup();
    for (const i of [1, 2, 3]) await deploy(image(i));
    expect(deleted).toEqual([]);
    await deploy(image(4));
    expect(deleted).toEqual([image(1)]);
    await deploy(image(5));
    expect(deleted).toEqual([image(1), image(2)]);
    expect(store.get("acme/production")!.images).toEqual([
      image(5),
      image(4),
      image(3),
    ]);
  });

  it("starts from the image a record without a history runs", async () => {
    const { deploy, deleted, store } = await setup();
    await deploy(image(1));
    await store.patch("acme/production", (a) => {
      delete a.images;
    });
    for (const i of [2, 3, 4]) await deploy(image(i));
    expect(deleted).toEqual([image(1)]);
  });

  it("counts an image deployed again as the newest, once", async () => {
    const { deploy, deleted, store } = await setup();
    for (const i of [1, 2, 1, 1, 3]) await deploy(image(i));
    expect(deleted).toEqual([]);
    expect(store.get("acme/production")!.images).toEqual([
      image(3),
      image(1),
      image(2),
    ]);
  });

  it("keeps the rollback target, however old it is", async () => {
    const { deploy, deleted, store } = await setup();
    for (const i of [1, 2, 3]) await deploy(image(i));
    // The watchdog went back to the oldest one, then a new one ships.
    await store.patch("acme/production", (a) => {
      a.image = image(1);
    });
    await deploy(image(4));
    expect(deleted).toEqual([image(2)]);
    expect(store.get("acme/production")!.images).toContain(image(1));
  });

  it("never deletes an image another app or a stack revision holds, under any tag", async () => {
    const { deploy, deleted, stacks } = await setup();
    await deploy(image(1), "other");
    await stacks.mutate("crm", "production", (r) => {
      r.revisions.push({
        number: 1,
        digests: {
          web: image(2).replace("@", ":1.0@"),
        },
      });
    });
    for (const i of [1, 2, 3, 4, 5, 6]) await deploy(image(i));
    expect(deleted).toEqual([image(3)]);
  });

  it("deletes the image of a deploy that never became ready, and keeps the serving one", async () => {
    const { deploy, deleted, store, supervisor } = await setup();
    await deploy(image(1));
    supervisor.replace = async () => {
      throw new Error("container exited 1");
    };
    const failed = await deploy(image(2)).catch((e: Error) => e);
    expect((failed as Error).message).toContain("did not become ready");
    expect(deleted).toEqual([image(2)]);
    // The same digest again, a change of settings only: it still serves.
    await deploy(image(1)).catch(() => {});
    expect(deleted).toEqual([image(2)]);
    expect(store.get("acme/production")!.image).toBe(image(1));
  });

  it("deploys although Docker refuses the delete, and tries again on the next one", async () => {
    const { deploy, deleted, refuse, store } = await setup();
    refuse.add(image(1));
    for (const i of [1, 2, 3, 4]) await deploy(image(i));
    expect(deleted).toEqual([]);
    expect(store.get("acme/production")!.image).toBe(image(4));
    refuse.clear();
    await deploy(image(5));
    expect(deleted.toSorted()).toEqual([image(1), image(2)]);
  });

  it("leaves an image loaded on the host by id alone: no registry can give it back", async () => {
    const { deleted, pruner } = await setup();
    expect(await pruner.remove([`sha256:${digest(1)}`, "acme:local"])).toEqual(
      [],
    );
    expect(deleted).toEqual([]);
  });

  it("a stack answers the images its dropped revisions named", async () => {
    const { stacks, deleted, pruner } = await setup();
    await stacks.mutate("crm", "production", (r) => {
      for (let i = 1; i <= StackStore.KEEP_REVISIONS + 2; i++)
        r.revisions.push({
          number: i,
          digests: { db: image(100, "postgres"), web: image(i) },
        });
      r.revision = StackStore.KEEP_REVISIONS + 2;
    });
    const dropped = await stacks.prune("crm", "production");
    expect(dropped).toContain(image(1));
    await pruner.remove(dropped);
    // `postgres` is still what every kept revision runs.
    expect(deleted.toSorted()).toEqual([image(1), image(2)]);
  });
});

const socket = await reachableDocker();

describe.skipIf(!socket)("throwaway containers on Docker", () => {
  it("take their anonymous volumes with them only when asked", async () => {
    const docker = new DockerClient(socket);
    const volumesOf = async (volumes?: boolean) => {
      const name = `bay-volumes-${process.pid}-${volumes ? "gone" : "kept"}`;
      // The image declares VOLUME /data, as Postgres does for its database.
      await docker.create(name, {
        key: name,
        image: "redis:7-alpine",
        env: {},
        mounts: [],
        noNetwork: true,
        noRestart: true,
      });
      const [mount] = (await docker.inspect(name))!.Mounts;
      expect(mount.Type).toBe("volume");
      await docker.removeContainer(name, volumes ? { volumes } : undefined);
      const left = await docker.request("GET", `/volumes/${mount.Name}`).then(
        () => true,
        () => false,
      );
      if (left) await docker.request("DELETE", `/volumes/${mount.Name}`);
      return left;
    };
    expect(await volumesOf()).toBe(true);
    expect(await volumesOf(true)).toBe(false);
  }, 120_000);
});
