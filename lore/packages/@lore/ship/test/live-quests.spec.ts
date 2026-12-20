import {
  LiveQuestRegistry,
  ProjectCapabilityController,
  ProjectController,
  type RecordedQuestCommits,
} from "@lore/core/api";
import {
  Alepha,
  RuntimeRulesProvider,
  RuntimeViolationRecorder,
  z,
} from "alepha";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import { BackgroundTaskProvider } from "alepha/background";
import { CloudflareDeployClient } from "alepha/cli/infra-lib";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer, ServerEventLoopProbe } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AncestryPair,
  type AncestrySource,
  AppController,
  ArtifactController,
  CommitAncestryLookup,
  CommitAncestryService,
  CommitQuestSetService,
  DeployGate,
  DeployService,
  LiveQuestController,
  LiveQuestService,
  LoreShipApi,
  QuestBitmap,
  RollbackService,
} from "../src/api/index.ts";
import {
  appInstances,
  artifacts,
  commitAncestries,
  commitQuestSets,
  deployments,
} from "../src/schemas/index.ts";
import { packedArtifact } from "../src/testing/index.ts";
import { DeployTargetRows } from "./support/deployTargets.ts";

/**
 * Live quests (#E154, folio #F1516): a pushed commit keeps the quests its
 * history references, every deployment snapshots the commit it ran, and a
 * copy's live set is its newest succeeded deployment's commit's set.
 *
 * Ship boots alone here, so Plan's half of the seam (the commits recorded on
 * each quest) is registered on the core registry by the spec, as Plan does it.
 */
const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };
const userDataSchema = z.object({ username: z.string(), email: z.email() });

class TestRows {
  public readonly deployments = $repository(deployments);
  public readonly instances = $repository(appInstances);
  public readonly artifacts = $repository(artifacts);
  public readonly sets = $repository(commitQuestSets);
  public readonly ancestries = $repository(commitAncestries);
}

/**
 * The repository, as the spec states it (#Q5184): which recorded shas are in
 * which deployed commit's history. Not connected unless a test says so, as
 * a project with no GitHub repository.
 */
class TestAncestry extends CommitAncestryLookup {
  public connected = false;
  /**
   * `head:sha` pairs that are ancestors; every other pair is not.
   */
  public history = new Set<string>();
  /**
   * `head:sha` pairs GitHub cannot answer yet (a head it does not hold).
   */
  public pending = new Set<string>();
  public asked: AncestryPair[] = [];
  /**
   * When set, every lookup waits on it: GitHub slow to answer.
   */
  public hold?: Promise<void>;

  public override async source(): Promise<AncestrySource | undefined> {
    return this.connected
      ? { connection: {} as AncestrySource["connection"] }
      : undefined;
  }

  public override async lookup(
    _source: AncestrySource,
    pairs: AncestryPair[],
  ): Promise<Array<boolean | undefined>> {
    this.asked.push(...pairs);
    await this.hold;
    return pairs.map((pair) => {
      const key = `${pair.head}:${pair.sha}`;
      return this.pending.has(key) ? undefined : this.history.has(key);
    });
  }
}

/**
 * The ancestry service, with the race a test can stage (#Q5783): `pending`
 * answers `asked` when set, as if a pair had been answered after the push
 * asked about it. Unset, it is the real service.
 */
class TestCommitAncestry extends CommitAncestryService {
  public asked?: string[];

  public override async pending(
    ...args: Parameters<CommitAncestryService["pending"]>
  ): Promise<string[]> {
    return this.asked ?? super.pending(...args);
  }
}

/**
 * Plan's source, as the spec states it: what `quest.commits` would answer.
 */
class TestRecordedCommits {
  public recorded: RecordedQuestCommits[] = [];
  /**
   * How many times the source was read: a brief `listApps` must not read it.
   */
  public reads = 0;
}

const sha = (seed: string) => seed.repeat(40).slice(0, 40);

const setup = async () => {
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      SERVER_PORT: 0,
      DATABASE_URL: ":memory:",
      APP_SECRET: "a-strong-and-unique-app-secret-for-tests",
    },
  });
  alepha.with({ provide: CommitAncestryLookup, use: TestAncestry });
  alepha.with({ provide: CommitAncestryService, use: TestCommitAncestry });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(AlephaFake);
  alepha.with(LoreShipApi);
  alepha.with(TestRows);
  alepha.with(DeployTargetRows);
  alepha.with(TestRecordedCommits);
  alepha.inject(RuntimeViolationRecorder);
  await alepha.start();
  const recorded = alepha.inject(TestRecordedCommits);
  alepha.inject(LiveQuestRegistry).registerCommits(async () => {
    recorded.reads += 1;
    return recorded.recorded;
  });
  return alepha;
};

describe("QuestBitmap", () => {
  it("round-trips a set, and two equal sets encode alike", ({ expect }) => {
    const numbers = [1, 7, 8, 9, 3786, 42];

    const encoded = QuestBitmap.encode(numbers);

    expect([...QuestBitmap.decode(encoded)].sort((a, b) => a - b)).toEqual([
      1, 7, 8, 9, 42, 3786,
    ]);
    expect(QuestBitmap.encode([...numbers].toReversed())).toBe(encoded);
    expect(QuestBitmap.encode([])).toBe("");
    expect(QuestBitmap.decode("").size).toBe(0);
  });

  it("keeps 5,000 quests well under a kilobyte", ({ expect }) => {
    const all = Array.from({ length: 5_000 }, (_, i) => i + 1);

    expect(QuestBitmap.encode(all).length).toBeLessThan(900);
  });

  it("refuses a number it cannot hold", ({ expect }) => {
    expect(() => QuestBitmap.encode([0])).toThrow(/out of range/);
    expect(() => QuestBitmap.encode([QuestBitmap.MAX_NUMBER + 1])).toThrow(
      /out of range/,
    );
  });

  it("tests membership in O(1) on raw bitmap bytes without materializing a Set (#Q5737)", ({
    expect,
  }) => {
    const numbers = [1, 7, 8, 9, 63, 64, 5_700, QuestBitmap.MAX_NUMBER];
    const bytes = QuestBitmap.decodeBytes(QuestBitmap.encode(numbers));

    for (const n of numbers) {
      expect(QuestBitmap.has(bytes, n)).toBe(true);
    }
    for (const absent of [
      0,
      -1,
      1.5,
      Number.NaN,
      2,
      6,
      10,
      62,
      65,
      5_699,
      5_701,
      QuestBitmap.MAX_NUMBER - 1,
      QuestBitmap.MAX_NUMBER + 1,
    ]) {
      expect(QuestBitmap.has(bytes, absent)).toBe(false);
    }

    const empty = QuestBitmap.decodeBytes("");
    expect(empty.length).toBe(0);
    expect(QuestBitmap.has(empty, 1)).toBe(false);
    expect(QuestBitmap.toSet(bytes)).toEqual(new Set(numbers));
  });

  it("diffs two raw bitmaps byte-wise in strictly ascending order (#Q5737)", ({
    expect,
  }) => {
    const empty = QuestBitmap.decodeBytes("");
    const before = QuestBitmap.decodeBytes(
      QuestBitmap.encode([1, 2, 8, 9, 50, 5_700]),
    );
    const after = QuestBitmap.decodeBytes(
      QuestBitmap.encode([1, 3, 8, 10, 50, 6_000]),
    );

    expect(QuestBitmap.diff(after, after)).toEqual({ added: [], removed: [] });
    expect(QuestBitmap.diff(after, empty)).toEqual({
      added: [1, 3, 8, 10, 50, 6_000],
      removed: [],
    });
    expect(QuestBitmap.diff(empty, before)).toEqual({
      added: [],
      removed: [1, 2, 8, 9, 50, 5_700],
    });
    expect(QuestBitmap.diff(after, before)).toEqual({
      added: [3, 10, 6_000],
      removed: [2, 9, 5_700],
    });
    // Shorter `after` bitmap compared to longer `before` bitmap.
    const shorter = QuestBitmap.decodeBytes(QuestBitmap.encode([1, 4]));
    expect(QuestBitmap.diff(shorter, before)).toEqual({
      added: [4],
      removed: [2, 8, 9, 50, 5_700],
    });
  });
});

describe("live quests", () => {
  let alepha: Alepha;

  beforeEach(async () => {
    alepha = await setup();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const world = async () => {
    const fake = alepha.inject(FakeProvider).generate(userDataSchema);
    const created = await alepha
      .inject(AdminUserController)
      .createUser.fetch(
        { body: { ...fake, roles: ["user"] } },
        { user: adminUser },
      );
    const user = { id: created.data.id, roles: created.data.roles };
    const project = (
      await alepha
        .inject(ProjectController)
        .createProject.fetch(
          { body: { title: `Live ${crypto.randomUUID().slice(0, 8)}` } },
          { user },
        )
    ).data;
    await alepha.inject(ProjectCapabilityController).setCapability.fetch(
      {
        params: { projectId: project.id, key: "ship" },
        body: { enabled: true },
      },
      { user },
    );
    const copy = async (env: string) =>
      (
        await alepha
          .inject(AppController)
          .createApp.fetch(
            { params: { projectId: project.id }, body: { app: "my-app", env } },
            { user },
          )
      ).data;
    const instance = await copy("production");
    return { user, project, instance, copy };
  };

  const push = async (
    w: Awaited<ReturnType<typeof world>>,
    body: {
      tag?: string;
      commitSha?: string;
      dirty?: boolean;
      quests?: { base?: string; numbers: number[]; complete: boolean };
      walked?: string[];
      appQuests?: {
        paths: string;
        base?: string;
        numbers: number[];
        complete: boolean;
      };
      appWalked?: string[];
      filler?: string;
    },
  ) =>
    (
      await alepha.inject(ArtifactController).pushArtifact.fetch(
        {
          params: { projectId: w.project.id },
          body: {
            app: "my-app",
            tag: body.tag ?? "latest",
            commitSha: body.commitSha,
            dirty: body.dirty,
            file: await packedArtifact({
              manifest: {
                manifestVersion: 2,
                project: "my-app",
                runtimes: [{ runtime: "workerd", entry: "index.js" }],
              },
              filler: body.filler ?? crypto.randomUUID(),
            }),
            ...(body.quests
              ? { quests: { version: 1 as const, ...body.quests } }
              : {}),
            ...(body.walked
              ? {
                  commits: new File(
                    [JSON.stringify(body.walked)],
                    "commits.json",
                    { type: "application/json" },
                  ),
                }
              : {}),
            ...(body.appQuests
              ? { appQuests: { version: 1 as const, ...body.appQuests } }
              : {}),
            ...(body.appWalked
              ? {
                  appCommits: new File(
                    [JSON.stringify(body.appWalked)],
                    "app-commits.json",
                    { type: "application/json" },
                  ),
                }
              : {}),
          },
        },
        { user: w.user },
      )
    ).data;

  /**
   * A succeeded run, written as the runner leaves it.
   */
  const ran = async (
    w: Awaited<ReturnType<typeof world>>,
    run: {
      instanceId?: string;
      commitSha?: string;
      dirty?: boolean;
      at: string;
      status?: string;
    },
  ) =>
    await alepha.inject(TestRows).deployments.create({
      projectId: w.project.id,
      instanceId: run.instanceId ?? w.instance.id,
      app: "my-app",
      tag: "latest",
      sha256: "e".repeat(64),
      status: run.status ?? "succeeded",
      createdAt: run.at,
      finishedAt: run.at,
      ...(run.commitSha ? { commitSha: run.commitSha } : {}),
      ...(run.dirty === undefined ? {} : { dirty: run.dirty }),
    } as never);

  const setOf = async (projectId: number, commit: string) =>
    (
      await alepha.inject(CommitQuestSetService).setsOf(projectId, [commit])
    ).get(commit);

  describe("pushing a commit", () => {
    it("keeps the full set of a first push, with the quests whose recorded sha it walked", async ({
      expect,
    }) => {
      // The message refs, plus a quest named by no message whose recorded
      // sha (an abbreviated one) is among the walked commits: the rebased
      // history's second source.
      const w = await world();
      alepha.inject(TestRecordedCommits).recorded = [
        { number: 50, shas: [sha("b").slice(0, 9)], completed: true },
        { number: 51, shas: [sha("9")], completed: true },
      ];

      const result = await push(w, {
        commitSha: sha("a"),
        quests: { numbers: [12, 30], complete: true },
        walked: [sha("a"), sha("b")],
      });

      expect(result.quests).toEqual({ count: 3, complete: true });
      const set = await setOf(w.project.id, sha("a"));
      expect([...(set?.numbers ?? [])].sort((a, b) => a - b)).toEqual([
        12, 30, 50,
      ]);
      expect(set?.complete).toBe(true);
      const [artifact] = await alepha.inject(TestRows).artifacts.findMany({});
      expect(artifact?.commitSha).toBe(sha("a"));
    });

    it("adds the base's set to an incremental push", async ({ expect }) => {
      const w = await world();
      await push(w, {
        commitSha: sha("a"),
        quests: { numbers: [1, 2], complete: true },
        walked: [sha("a")],
      });

      await push(w, {
        commitSha: sha("c"),
        quests: { base: sha("a"), numbers: [3], complete: true },
        walked: [sha("c")],
      });

      const set = await setOf(w.project.id, sha("c"));
      expect([...(set?.numbers ?? [])].sort((a, b) => a - b)).toEqual([
        1, 2, 3,
      ]);
      expect(set?.complete).toBe(true);
    });

    it("is partial when it rests on a partial base, or a base Lore does not have", async ({
      expect,
    }) => {
      const w = await world();
      await push(w, {
        commitSha: sha("a"),
        quests: { numbers: [1], complete: false },
        walked: [sha("a")],
      });

      await push(w, {
        commitSha: sha("c"),
        quests: { base: sha("a"), numbers: [3], complete: true },
        walked: [sha("c")],
      });
      await push(w, {
        commitSha: sha("d"),
        quests: { base: sha("f"), numbers: [4], complete: true },
        walked: [sha("d")],
      });

      expect((await setOf(w.project.id, sha("c")))?.complete).toBe(false);
      expect((await setOf(w.project.id, sha("d")))?.complete).toBe(false);
      expect(
        [...((await setOf(w.project.id, sha("c")))?.numbers ?? [])].sort(
          (a, b) => a - b,
        ),
      ).toEqual([1, 3]);
    });

    it("lets a complete set replace a partial one, never the reverse", async ({
      expect,
    }) => {
      const w = await world();
      const service = alepha.inject(CommitQuestSetService);
      const input = {
        projectId: w.project.id,
        commitSha: sha("a"),
        walked: [],
      };

      await service.record({ ...input, numbers: [1, 9], complete: false });
      await service.record({ ...input, numbers: [1, 2], complete: true });
      await service.record({ ...input, numbers: [7], complete: false });

      const set = await setOf(w.project.id, sha("a"));
      expect([...(set?.numbers ?? [])].sort((a, b) => a - b)).toEqual([1, 2]);
      expect(set?.complete).toBe(true);
      expect(await alepha.inject(TestRows).sets.findMany({})).toHaveLength(1);
    });

    it("merges two partial sets of one commit", async ({ expect }) => {
      const w = await world();
      const service = alepha.inject(CommitQuestSetService);
      const input = {
        projectId: w.project.id,
        commitSha: sha("a"),
        walked: [],
      };

      await service.record({ ...input, numbers: [1], complete: false });
      await service.record({ ...input, numbers: [2], complete: false });

      expect(
        [...((await setOf(w.project.id, sha("a")))?.numbers ?? [])].sort(
          (a, b) => a - b,
        ),
      ).toEqual([1, 2]);
    });

    it("records the set on an idempotent re-push of the same bytes", async ({
      expect,
    }) => {
      // The set belongs to the commit, not to the bytes.
      const w = await world();
      await push(w, { tag: "1.0.0", commitSha: sha("a"), filler: "same" });

      const again = await push(w, {
        tag: "1.0.0",
        commitSha: sha("a"),
        filler: "same",
        quests: { numbers: [5], complete: true },
        walked: [sha("a")],
      });

      expect(again.stored).toBe(false);
      expect(again.quests).toEqual({ count: 1, complete: true });
    });

    it("keeps no set without a commit, and stores dirty on the artifact", async ({
      expect,
    }) => {
      const w = await world();

      const result = await push(w, {
        dirty: true,
        quests: { numbers: [5], complete: true },
      });

      expect(result.quests).toBeUndefined();
      expect(await alepha.inject(TestRows).sets.findMany({})).toHaveLength(0);
      const [artifact] = await alepha.inject(TestRows).artifacts.findMany({});
      expect(artifact?.dirty).toBe(true);
    });

    it("takes a push carrying every part at once, past the framework's 10-part default", async ({
      expect,
    }) => {
      // app, tag, commitSha, force, manifest, quests, appQuests, dirty,
      // file, maps, schema, commits, appCommits: thirteen parts, where the
      // default refused eleven with a 413 before the gate ran.
      const w = await world();
      const json = (name: string, value: unknown) =>
        new File([JSON.stringify(value)], name, { type: "application/json" });

      const pushed = await alepha.inject(ArtifactController).pushArtifact.fetch(
        {
          params: { projectId: w.project.id },
          body: {
            app: "my-app",
            tag: "latest",
            commitSha: sha("a"),
            force: true,
            manifest: {
              manifestVersion: 2,
              project: "my-app",
              runtimes: [{ runtime: "node", entry: "index.node.js" }],
            } as never,
            quests: { version: 1, numbers: [3], complete: true },
            appQuests: {
              version: 1,
              paths: "docs",
              numbers: [3],
              complete: true,
            },
            dirty: false,
            file: await packedArtifact(),
            maps: new File(["maps"], "maps.tar.zst"),
            schema: json("schema.json", { version: 1, dialects: {} }),
            commits: json("commits.json", [sha("a")]),
            appCommits: json("app-commits.json", [sha("a")]),
          },
        },
        { user: w.user },
      );

      expect(pushed.data.quests).toEqual({ count: 1, complete: true });
      expect(pushed.data.appQuests).toEqual({ count: 1, complete: true });
    });

    it("refuses a commit list that is not one", async ({ expect }) => {
      const w = await world();

      await expect(
        alepha.inject(ArtifactController).pushArtifact.fetch(
          {
            params: { projectId: w.project.id },
            body: {
              app: "my-app",
              tag: "latest",
              commitSha: sha("a"),
              file: await packedArtifact(),
              quests: { version: 1, numbers: [1], complete: true },
              commits: new File(['["not a sha"]'], "commits.json"),
            },
          },
          { user: w.user },
        ),
      ).rejects.toThrow(/not a list of commit shas/);
      expect(await alepha.inject(TestRows).artifacts.findMany({})).toHaveLength(
        0,
      );
    });
  });

  describe("the known-commits read", () => {
    it("answers which of 200 shas have a set, in the order asked", async ({
      expect,
    }) => {
      const w = await world();
      const service = alepha.inject(CommitQuestSetService);
      const shas = Array.from({ length: 200 }, (_, i) =>
        i.toString(16).padStart(40, "0"),
      );
      await service.record({
        projectId: w.project.id,
        commitSha: shas[150] as string,
        numbers: [1],
        walked: [],
        complete: true,
      });
      await service.record({
        projectId: w.project.id,
        commitSha: shas[3] as string,
        numbers: [1],
        walked: [],
        complete: false,
      });

      const answer = (
        await alepha
          .inject(LiveQuestController)
          .findKnownCommits.fetch(
            { params: { projectId: w.project.id }, body: { shas } },
            { user: w.user },
          )
      ).data;

      expect(answer.known).toEqual([
        { sha: shas[3], complete: false },
        { sha: shas[150], complete: true },
      ]);
    });

    it("never answers another project's sets", async ({ expect }) => {
      const first = await world();
      const second = await world();
      await alepha.inject(CommitQuestSetService).record({
        projectId: first.project.id,
        commitSha: sha("a"),
        numbers: [1],
        walked: [],
        complete: true,
      });

      expect(
        await alepha
          .inject(CommitQuestSetService)
          .known(second.project.id, [sha("a")]),
      ).toEqual([]);
    });
  });

  describe("an app that declares its paths (#Q3868)", () => {
    const docs = { app: "my-app", paths: "docs" };

    const appSetOf = async (projectId: number, commit: string) =>
      (
        await alepha
          .inject(CommitQuestSetService)
          .appSetsOf(projectId, [{ app: "my-app", sha: commit }])
      ).get(CommitQuestSetService.appKey("my-app", commit));

    const sorted = (numbers: Set<number> | undefined) =>
      [...(numbers ?? [])].sort((a, b) => a - b);

    it("keeps the app's set beside the whole history, and reads it as what is live", async ({
      expect,
    }) => {
      const w = await world();
      alepha.inject(TestRecordedCommits).recorded = [
        // Recorded on a commit that touched the paths, and on one that did
        // not (the pushed commit itself): only the first is the app's.
        { number: 50, shas: [sha("b")], completed: true },
        { number: 51, shas: [sha("a")], completed: true },
        // Done, and merged after this build.
        { number: 60, shas: [sha("9")], completed: true },
      ];

      const result = await push(w, {
        commitSha: sha("a"),
        quests: { numbers: [1, 2, 3], complete: true },
        walked: [sha("a"), sha("b")],
        appQuests: { paths: "docs", numbers: [2], complete: true },
        appWalked: [sha("b")],
      });
      await ran(w, { commitSha: sha("a"), at: "2026-11-01T00:00:00.000Z" });

      expect(result.quests).toEqual({ count: 5, complete: true });
      expect(result.appQuests).toEqual({ count: 2, complete: true });
      expect(sorted((await setOf(w.project.id, sha("a")))?.numbers)).toEqual([
        1, 2, 3, 50, 51,
      ]);
      expect(sorted((await appSetOf(w.project.id, sha("a")))?.numbers)).toEqual(
        [2, 50],
      );

      const live = alepha.inject(LiveQuestService);
      const detail = await live.instance(w.project.id, w.instance.id);
      expect(detail?.state).toBe("known");
      expect(detail?.scoped).toBe(true);
      expect(detail?.live).toEqual([2, 50]);
      // A quest of another app in the same history is live nowhere here.
      expect(await live.whereLive(w.project.id, 1)).toEqual([]);
      expect(await live.whereLive(w.project.id, 2)).toMatchObject([
        { instanceId: w.instance.id, app: "my-app" },
      ]);
      // Behind stays on the whole history: 51 is merged in this build, so
      // it is not behind although the app's paths never saw it.
      expect(detail?.behind).toEqual([60]);
      expect(
        (await live.behindCounts(w.project.id, [w.instance.id])).get(
          w.instance.id,
        ),
      ).toBe(1);
    });

    it("builds on the app's own base, walked with the same paths", async ({
      expect,
    }) => {
      const w = await world();
      await push(w, {
        commitSha: sha("a"),
        quests: { numbers: [1, 2], complete: true },
        walked: [sha("a")],
        appQuests: { paths: "docs", numbers: [2], complete: true },
        appWalked: [sha("a")],
      });
      await push(w, {
        commitSha: sha("c"),
        quests: { base: sha("a"), numbers: [3], complete: true },
        walked: [sha("c")],
        appQuests: {
          paths: "docs",
          base: sha("a"),
          numbers: [],
          complete: true,
        },
        appWalked: [],
      });

      // The whole history's base is never the app's: 1 stays out.
      const set = await appSetOf(w.project.id, sha("c"));
      expect(sorted(set?.numbers)).toEqual([2]);
      expect(set?.complete).toBe(true);
      expect(sorted((await setOf(w.project.id, sha("c")))?.numbers)).toEqual([
        1, 2, 3,
      ]);
    });

    it("knows a commit for an app only with the paths its set was walked with", async ({
      expect,
    }) => {
      const w = await world();
      const service = alepha.inject(CommitQuestSetService);
      await service.record({
        projectId: w.project.id,
        commitSha: sha("a"),
        scope: docs,
        numbers: [2],
        walked: [],
        complete: true,
      });
      const ask = async (body: { app?: string; paths?: string }) =>
        (
          await alepha.inject(LiveQuestController).findKnownCommits.fetch(
            {
              params: { projectId: w.project.id },
              body: { shas: [sha("a")], ...body },
            },
            { user: w.user },
          )
        ).data;

      // The app is echoed, so a pusher can tell this Lore from one that
      // ignores the question and answers the whole-history sets.
      expect(await ask(docs)).toEqual({
        known: [{ sha: sha("a"), complete: true }],
        app: "my-app",
      });
      expect(await ask({ app: "my-app", paths: "docs\nlib" })).toEqual({
        known: [],
        app: "my-app",
      });
      expect(await ask({ app: "other", paths: "docs" })).toEqual({
        known: [],
        app: "other",
      });
      // The app's set is not a whole-history one.
      expect(await ask({})).toEqual({ known: [] });
    });

    it("starts over when the paths change: a base walked with others is none, and the row is replaced", async ({
      expect,
    }) => {
      const w = await world();
      const service = alepha.inject(CommitQuestSetService);
      await service.record({
        projectId: w.project.id,
        commitSha: sha("a"),
        scope: docs,
        numbers: [2],
        walked: [],
        complete: true,
      });

      // A pusher that still names the old base: partial, and nothing of
      // the old set is carried over.
      const stale = await service.record({
        projectId: w.project.id,
        commitSha: sha("c"),
        scope: { app: "my-app", paths: "lib" },
        base: sha("a"),
        numbers: [7],
        walked: [],
        complete: true,
      });
      expect(sorted(stale.numbers)).toEqual([7]);
      expect(stale.complete).toBe(false);

      // The same commit pushed again with new paths: the complete set the
      // old paths found is replaced, not kept.
      await service.record({
        projectId: w.project.id,
        commitSha: sha("a"),
        scope: { app: "my-app", paths: "lib" },
        numbers: [9],
        walked: [],
        complete: true,
      });
      const set = await appSetOf(w.project.id, sha("a"));
      expect(sorted(set?.numbers)).toEqual([9]);
      expect(set?.paths).toBe("lib");
    });

    it("claims no diff between a run walked with the app's paths and one that was not", async ({
      expect,
    }) => {
      const w = await world();
      const service = alepha.inject(CommitQuestSetService);
      const whole = { walked: [], complete: true };
      await service.record({
        ...whole,
        projectId: w.project.id,
        commitSha: sha("a"),
        numbers: [1, 2],
      });
      await service.record({
        ...whole,
        projectId: w.project.id,
        commitSha: sha("b"),
        numbers: [1, 2, 3],
      });
      await service.record({
        ...whole,
        projectId: w.project.id,
        commitSha: sha("b"),
        scope: docs,
        numbers: [2, 3],
      });
      // Deployed before the app declared its paths, then after.
      await ran(w, { commitSha: sha("a"), at: "2026-11-01T00:00:00.000Z" });
      await ran(w, { commitSha: sha("b"), at: "2026-11-02T00:00:00.000Z" });

      const live = alepha.inject(LiveQuestService);
      const detail = await live.instance(w.project.id, w.instance.id);

      expect(detail?.live).toEqual([2, 3]);
      expect(detail?.runs[0]).toEqual({
        deploymentId: detail?.runs[0]?.deploymentId,
        known: false,
      });
      // "Since" still reaches back through the older run: 2 was live then
      // too.
      expect((await live.whereLive(w.project.id, 2))[0]?.since).toBe(
        "2026-11-01T00:00:00.000Z",
      );
    });

    it("reads every carrying copy's history at once: quest_get on twelve copies breaks no rule (#Q5347)", async ({
      expect,
    }) => {
      const w = await world();
      const service = alepha.inject(CommitQuestSetService);
      await service.record({
        projectId: w.project.id,
        commitSha: sha("a"),
        numbers: [1],
        complete: true,
        walked: [],
      });
      await service.record({
        projectId: w.project.id,
        commitSha: sha("b"),
        numbers: [2],
        complete: true,
        walked: [],
      });
      const copies = [w.instance];
      for (let i = 1; i < 12; i++) copies.push(await w.copy(`env-${i}`));
      for (const [i, copy] of copies.entries()) {
        await ran(w, {
          instanceId: copy.id,
          commitSha: sha("b"),
          at: "2026-11-01T00:00:00.000Z",
        });
        await ran(w, {
          instanceId: copy.id,
          commitSha: sha("a"),
          at: `2026-11-0${2 + (i % 2)}T00:00:00.000Z`,
        });
      }
      const violations = alepha.inject(RuntimeViolationRecorder);
      violations.clear();

      const live = await alepha
        .inject(RuntimeRulesProvider)
        .runUnit({ kind: "request", route: "/mcp" }, () =>
          alepha.inject(LiveQuestService).whereLive(w.project.id, 1),
        );

      expect(live).toHaveLength(12);
      expect(live.find((it) => it.instanceId === copies[1]?.id)?.since).toBe(
        "2026-11-03T00:00:00.000Z",
      );
      expect(live.find((it) => it.instanceId === copies[0]?.id)?.since).toBe(
        "2026-11-02T00:00:00.000Z",
      );
      violations.expectNone();
    });

    it("reads busy copies' histories within the row limit, and a quiet copy crowded out of a read alone (#Q5347)", async ({
      expect,
    }) => {
      const w = await world();
      await alepha.inject(CommitQuestSetService).record({
        projectId: w.project.id,
        commitSha: sha("a"),
        numbers: [1],
        complete: true,
        walked: [],
      });
      const copies = [w.instance];
      for (let i = 1; i < 12; i++) copies.push(await w.copy(`env-${i}`));
      const runs = (instanceId: string, count: number, day: number) =>
        Array.from({ length: count }, (_, i) => ({
          projectId: w.project.id,
          instanceId,
          app: "my-app",
          tag: "latest",
          sha256: "e".repeat(64),
          status: "succeeded",
          commitSha: sha("a"),
          createdAt: new Date(Date.UTC(2026, 10, day, 0, i)).toISOString(),
          finishedAt: new Date(Date.UTC(2026, 10, day, 0, i)).toISOString(),
        }));
      // Ten busy copies fill the first read; the eleventh's 200 newer runs
      // fill the second, which the quiet twelfth shares.
      const rows = alepha.inject(TestRows).deployments;
      for (const [i, copy] of copies.slice(0, 11).entries()) {
        await rows.createMany(runs(copy.id, i === 10 ? 200 : 100, 10) as never);
      }
      await rows.createMany(runs(copies[11]!.id, 2, 2) as never);
      const violations = alepha.inject(RuntimeViolationRecorder);
      violations.clear();

      const live = await alepha
        .inject(RuntimeRulesProvider)
        .runUnit({ kind: "request", route: "/mcp" }, () =>
          alepha.inject(LiveQuestService).whereLive(w.project.id, 1),
        );

      expect(live).toHaveLength(12);
      expect(live.find((it) => it.instanceId === copies[11]?.id)?.since).toBe(
        "2026-11-02T00:00:00.000Z",
      );
      violations.expectNone();
    });

    it("leaves a copy of another app in the project on the whole history", async ({
      expect,
    }) => {
      const w = await world();
      const service = alepha.inject(CommitQuestSetService);
      await service.record({
        projectId: w.project.id,
        commitSha: sha("a"),
        numbers: [1, 2],
        walked: [],
        complete: true,
      });
      await service.record({
        projectId: w.project.id,
        commitSha: sha("a"),
        scope: { app: "other-app", paths: "docs" },
        numbers: [2],
        walked: [],
        complete: true,
      });
      await ran(w, { commitSha: sha("a"), at: "2026-11-01T00:00:00.000Z" });

      const detail = await alepha
        .inject(LiveQuestService)
        .instance(w.project.id, w.instance.id);

      expect(detail?.scoped).toBeUndefined();
      expect(detail?.live).toEqual([1, 2]);
    });
  });

  describe("a deployment's commit", () => {
    const onTarget = async (type: "cloudflare" | "bay") => {
      const w = await world();
      const rows = alepha.inject(TestRows);
      const targets = alepha.inject(DeployTargetRows);
      await rows.instances.updateById(
        w.instance.id,
        type === "cloudflare"
          ? {
              accountId: (await targets.cloudflareAccount(w.project.id)).id,
            }
          : { machineId: (await targets.machine(w.project.id)).id },
      );
      return w;
    };

    it("is snapshotted from the artifact on Cloudflare, and survives latest being replaced", async ({
      expect,
    }) => {
      // A UI deploy of a CI push: the deploy runs no git, the commit follows
      // the bytes.
      const w = await onTarget("cloudflare");
      await push(w, { commitSha: sha("a"), dirty: true });

      const row = await alepha.inject(DeployService).queue({
        projectId: w.project.id,
        instanceId: w.instance.id,
        tag: "latest",
      });
      await push(w, { commitSha: sha("b") });

      const kept = await alepha.inject(TestRows).deployments.findById(row.id);
      expect(kept?.commitSha).toBe(sha("a"));
      expect(kept?.dirty).toBe(true);
    });

    it("is snapshotted from the artifact on a Bay machine", async ({
      expect,
    }) => {
      const w = await onTarget("bay");
      await alepha.inject(ArtifactController).pushArtifact.fetch(
        {
          params: { projectId: w.project.id },
          body: {
            app: "my-app",
            tag: "latest",
            commitSha: sha("a"),
            dirty: false,
            file: await packedArtifact(),
          },
        },
        { user: w.user },
      );

      const row = await alepha.inject(DeployService).queue({
        projectId: w.project.id,
        instanceId: w.instance.id,
        tag: "latest",
      });

      expect(row.commandId).toBeDefined();
      expect(row.commitSha).toBe(sha("a"));
      expect(row.dirty).toBe(false);
    });

    it("is copied from the TARGET run by a fast rollback", async ({
      expect,
    }) => {
      const w = await onTarget("cloudflare");
      const rows = alepha.inject(TestRows);
      await rows.instances.updateById(w.instance.id, {
        resourceName: "acme-my-app",
      });
      const target = await rows.deployments.create({
        projectId: w.project.id,
        instanceId: w.instance.id,
        app: "my-app",
        tag: "1.0.0",
        sha256: "e".repeat(64),
        status: "succeeded",
        versionId: "v1",
        migrationsApplied: 0,
        commitSha: sha("a"),
        dirty: true,
        createdAt: "2026-11-01T00:00:00.000Z",
      } as never);
      await rows.deployments.create({
        projectId: w.project.id,
        instanceId: w.instance.id,
        app: "my-app",
        tag: "latest",
        sha256: "f".repeat(64),
        status: "succeeded",
        versionId: "v2",
        migrationsApplied: 0,
        commitSha: sha("b"),
        createdAt: "2026-11-02T00:00:00.000Z",
      } as never);
      const service = alepha.inject(RollbackService);
      // The token is opened by the gate since a copy may deploy through an
      // account (#Q4959).
      Object.assign(
        alepha.inject(DeployGate) as unknown as Record<string, unknown>,
        {
          seal: { open: () => "token" },
        },
      );
      const listVersions = CloudflareDeployClient.prototype.listVersions;
      const rollbackTo = CloudflareDeployClient.prototype.rollbackTo;
      CloudflareDeployClient.prototype.listVersions = async () => [
        { id: "v1" },
        { id: "v2" },
      ];
      CloudflareDeployClient.prototype.rollbackTo = async () => undefined;
      try {
        await service.rollback(w.project.id, target.id);
      } finally {
        CloudflareDeployClient.prototype.listVersions = listVersions;
        CloudflareDeployClient.prototype.rollbackTo = rollbackTo;
      }

      const [newest] = await rows.deployments.findMany({
        where: { instanceId: { eq: w.instance.id } },
        orderBy: [{ column: "createdAt", direction: "desc" }],
        limit: 1,
      });
      expect(newest?.status).toBe("succeeded");
      expect(newest?.commitSha).toBe(sha("a"));
      expect(newest?.dirty).toBe(true);
    });
  });

  describe("reading what runs", () => {
    const record = async (
      projectId: number,
      commit: string,
      numbers: number[],
      complete = true,
    ) =>
      await alepha.inject(CommitQuestSetService).record({
        projectId,
        commitSha: commit,
        numbers,
        walked: [],
        complete,
      });

    it("is the newest succeeded run's commit's set, so a rollback by either path is right with nothing recomputed", async ({
      expect,
    }) => {
      const w = await world();
      await record(w.project.id, sha("a"), [1, 2]);
      await record(w.project.id, sha("b"), [1, 2, 3]);
      await ran(w, { commitSha: sha("a"), at: "2026-11-01T00:00:00.000Z" });
      await ran(w, { commitSha: sha("b"), at: "2026-11-02T00:00:00.000Z" });
      await ran(w, {
        commitSha: sha("c"),
        at: "2026-11-02T12:00:00.000Z",
        status: "failed",
      });
      // The artifact-path rollback: an ordinary deploy of the older bytes.
      await ran(w, { commitSha: sha("a"), at: "2026-11-03T00:00:00.000Z" });

      const detail = await alepha
        .inject(LiveQuestService)
        .instance(w.project.id, w.instance.id);

      expect(detail?.state).toBe("known");
      expect(detail?.live).toEqual([1, 2]);
      expect(detail?.runs[0]).toMatchObject({
        known: true,
        added: [],
        removed: [3],
      });
      expect(detail?.runs[1]).toMatchObject({ added: [3], removed: [] });
      expect(
        await alepha.inject(LiveQuestService).whereLive(w.project.id, 3),
      ).toEqual([]);
    });

    it("says since when, from the newest unbroken run carrying the quest", async ({
      expect,
    }) => {
      const w = await world();
      await record(w.project.id, sha("a"), [1]);
      await record(w.project.id, sha("b"), [2]);
      await record(w.project.id, sha("c"), [1, 2]);
      await ran(w, { commitSha: sha("a"), at: "2026-11-01T00:00:00.000Z" });
      await ran(w, { commitSha: sha("b"), at: "2026-11-02T00:00:00.000Z" });
      await ran(w, { commitSha: sha("c"), at: "2026-11-03T00:00:00.000Z" });
      await ran(w, {
        commitSha: sha("c"),
        dirty: true,
        at: "2026-11-04T00:00:00.000Z",
      });

      const live = alepha.inject(LiveQuestService);

      expect(await live.whereLive(w.project.id, 1)).toEqual([
        {
          instanceId: w.instance.id,
          app: "my-app",
          env: "production",
          dirty: true,
          since: "2026-11-03T00:00:00.000Z",
        },
      ]);
      expect((await live.whereLive(w.project.id, 2))[0]?.since).toBe(
        "2026-11-02T00:00:00.000Z",
      );
    });

    it("counts behind as completed quests with a recorded commit, minus the live set", async ({
      expect,
    }) => {
      const w = await world();
      alepha.inject(TestRecordedCommits).recorded = [
        { number: 1, shas: [sha("1")], completed: true },
        { number: 2, shas: [sha("2")], completed: true },
        { number: 3, shas: [sha("3")], completed: false },
      ];
      await record(w.project.id, sha("a"), [1, 4]);
      await ran(w, { commitSha: sha("a"), at: "2026-11-01T00:00:00.000Z" });

      const detail = await alepha
        .inject(LiveQuestService)
        .instance(w.project.id, w.instance.id);

      expect(detail?.behind).toEqual([2]);
    });

    it("never counts behind a quest still landing, its pull request open (#Q5221)", async ({
      expect,
    }) => {
      const w = await world();
      const live = alepha.inject(LiveQuestService);
      alepha.inject(TestRecordedCommits).recorded = [
        { number: 1, shas: [sha("1")], completed: true },
        { number: 2, shas: [sha("2")], completed: true, landing: true },
      ];
      await record(w.project.id, sha("a"), [4]);
      await ran(w, { commitSha: sha("a"), at: "2026-11-01T00:00:00.000Z" });

      expect(
        (await live.instance(w.project.id, w.instance.id))?.behind,
      ).toEqual([1]);
      expect(
        (await live.behindCounts(w.project.id, [w.instance.id])).get(
          w.instance.id,
        ),
      ).toBe(1);
    });

    it("counts a quest linked after the fact to another quest's commit as live wherever that quest is, and never behind (#Q5128)", async ({
      expect,
    }) => {
      const w = await world();
      const live = alepha.inject(LiveQuestService);
      alepha.inject(TestRecordedCommits).recorded = [
        // The original, found by the push through its commit's message.
        { number: 1, shas: [sha("1")], completed: true },
        // Closed by triage on the original's commit, abbreviated: a link
        // made after the push, which reaches no set.
        {
          number: 2,
          shas: [sha("1").slice(0, 9)],
          completed: true,
          linkedShas: [sha("1").slice(0, 9)],
        },
        // Closed on a commit naming another quest, by its message only.
        {
          number: 3,
          shas: [sha("3")],
          completed: true,
          linkedShas: [sha("3")],
          linkedTo: [4],
        },
        // Linked to a commit of a quest the copy does not run.
        {
          number: 5,
          shas: [sha("6")],
          completed: true,
          linkedShas: [sha("6")],
        },
        { number: 6, shas: [sha("6")], completed: true },
        // Two quests sharing a commit both linked after the fact: a linked
        // commit vouches for nobody, so neither runs where quest 4 runs.
        {
          number: 7,
          shas: [sha("7")],
          completed: true,
          linkedShas: [sha("7")],
        },
        {
          number: 8,
          shas: [sha("7")],
          completed: true,
          linkedShas: [sha("7")],
          linkedTo: [9],
        },
      ];
      await record(w.project.id, sha("a"), [1, 4]);
      await ran(w, { commitSha: sha("a"), at: "2026-11-01T00:00:00.000Z" });

      const detail = await live.instance(w.project.id, w.instance.id);

      expect(detail?.live).toEqual([1, 2, 3, 4]);
      expect(detail?.behind).toEqual([5, 6, 7, 8]);
      expect(
        (await live.behindCounts(w.project.id, [w.instance.id])).get(
          w.instance.id,
        ),
      ).toBe(4);
      expect((await live.whereLive(w.project.id, 2)).length).toBe(1);
    });

    it("asks the repository about a done quest no stored set holds, and counts it live where its commit is an ancestor (#Q5184)", async ({
      expect,
    }) => {
      const w = await world();
      const live = alepha.inject(LiveQuestService);
      const repo = alepha.inject(CommitAncestryLookup) as TestAncestry;
      repo.connected = true;
      const head = sha("a");
      alepha.inject(TestRecordedCommits).recorded = [
        // (a) linked after the fact to a commit whose message names nothing.
        {
          number: 1,
          shas: [sha("1")],
          completed: true,
          linkedShas: [sha("1")],
        },
        // (b) recorded on its own commit after the push walked it, so no
        // set holds it.
        { number: 2, shas: [sha("2")], completed: true },
        // (c) linked to a commit whose message names only epics.
        {
          number: 3,
          shas: [sha("3").slice(0, 9)],
          completed: true,
          linkedShas: [sha("3").slice(0, 9)],
        },
        // Not in the deployed history: still behind.
        { number: 4, shas: [sha("4")], completed: true },
        // In the stored set already: never asked about.
        { number: 5, shas: [sha("5")], completed: true },
        // Not done: nothing a copy waits for, never asked about.
        { number: 6, shas: [sha("6")], completed: false },
        // Linked to quest 2's commit: in the history wherever 2 is.
        {
          number: 7,
          shas: [sha("2").slice(0, 8)],
          completed: true,
          linkedShas: [sha("2").slice(0, 8)],
        },
      ];
      repo.history = new Set([
        `${head}:${sha("1")}`,
        `${head}:${sha("2")}`,
        `${head}:${sha("3").slice(0, 9)}`,
      ]);
      await record(w.project.id, head, [5]);
      await ran(w, { commitSha: head, at: "2026-11-01T00:00:00.000Z" });

      // The read that finds them asks in the background (#Q5191).
      await live.instance(w.project.id, w.instance.id);
      await alepha.inject(BackgroundTaskProvider).flush();
      const detail = await live.instance(w.project.id, w.instance.id);

      expect(detail?.live).toEqual([1, 2, 3, 5, 7]);
      expect(detail?.behind).toEqual([4]);
      expect(
        (await live.behindCounts(w.project.id, [w.instance.id])).get(
          w.instance.id,
        ),
      ).toBe(1);
      expect((await live.whereLive(w.project.id, 2)).length).toBe(1);
      expect(repo.asked.map((pair) => pair.sha)).not.toContain(sha("5"));
      expect(repo.asked.map((pair) => pair.sha)).not.toContain(sha("6"));

      // Every answer is kept: the next reads ask the repository nothing.
      const asked = repo.asked.length;
      expect(asked).toBe(5);
      await live.instance(w.project.id, w.instance.id);
      await live.projectLiveness(w.project.id);
      expect(repo.asked.length).toBe(asked);
      expect(
        await alepha.inject(TestRows).ancestries.findMany({
          where: { projectId: { eq: w.project.id } },
        }),
      ).toHaveLength(5);
    });

    it("keeps no answer GitHub could not give, and asks again on the next read (#Q5184)", async ({
      expect,
    }) => {
      const w = await world();
      const live = alepha.inject(LiveQuestService);
      const repo = alepha.inject(CommitAncestryLookup) as TestAncestry;
      repo.connected = true;
      alepha.inject(TestRecordedCommits).recorded = [
        { number: 2, shas: [sha("2")], completed: true },
      ];
      const pair = `${sha("a")}:${sha("2")}`;
      repo.pending = new Set([pair]);
      repo.history = new Set([pair]);
      await record(w.project.id, sha("a"), [5]);
      await ran(w, { commitSha: sha("a"), at: "2026-11-01T00:00:00.000Z" });

      const background = alepha.inject(BackgroundTaskProvider);
      expect(
        (await live.instance(w.project.id, w.instance.id))?.behind,
      ).toEqual([2]);
      await background.flush();
      expect(
        await alepha.inject(TestRows).ancestries.findMany({
          where: { projectId: { eq: w.project.id } },
        }),
      ).toHaveLength(0);

      // The head reached GitHub since, but an unanswered pair waits before
      // it is asked again (#Q5191).
      repo.pending = new Set();
      await live.instance(w.project.id, w.instance.id);
      await background.flush();
      expect(repo.asked).toHaveLength(1);

      await alepha
        .inject(DateTimeProvider)
        .travel(CommitAncestryService.RETRY_AFTER_MS + 1000);
      await live.instance(w.project.id, w.instance.id);
      await background.flush();
      expect(
        (await live.instance(w.project.id, w.instance.id))?.behind,
      ).toEqual([]);
      expect(repo.asked).toHaveLength(2);
    });

    it("answers a read without waiting on GitHub, and asks a pair once while it is being asked (#Q5191)", async ({
      expect,
    }) => {
      const w = await world();
      const live = alepha.inject(LiveQuestService);
      const repo = alepha.inject(CommitAncestryLookup) as TestAncestry;
      repo.connected = true;
      let release = () => {};
      repo.hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      alepha.inject(TestRecordedCommits).recorded = [
        { number: 2, shas: [sha("2")], completed: true },
      ];
      repo.history = new Set([`${sha("a")}:${sha("2")}`]);
      await record(w.project.id, sha("a"), [5]);
      await ran(w, { commitSha: sha("a"), at: "2026-11-01T00:00:00.000Z" });

      // GitHub has not answered: the reads return, counting it behind.
      expect(
        (await live.instance(w.project.id, w.instance.id))?.behind,
      ).toEqual([2]);
      expect((await live.projectLiveness(w.project.id)).live.has(2)).toBe(
        false,
      );
      expect(repo.asked).toHaveLength(1);

      release();
      await alepha.inject(BackgroundTaskProvider).flush();
      expect(
        (await live.instance(w.project.id, w.instance.id))?.behind,
      ).toEqual([]);
      expect(repo.asked).toHaveLength(1);
    });

    it("leaves a done quest no stored set holds behind when the project has no repository to ask (#Q5184)", async ({
      expect,
    }) => {
      const w = await world();
      const repo = alepha.inject(CommitAncestryLookup) as TestAncestry;
      alepha.inject(TestRecordedCommits).recorded = [
        { number: 2, shas: [sha("2")], completed: true },
      ];
      repo.history = new Set([`${sha("a")}:${sha("2")}`]);
      await record(w.project.id, sha("a"), [5]);
      await ran(w, { commitSha: sha("a"), at: "2026-11-01T00:00:00.000Z" });

      const detail = await alepha
        .inject(LiveQuestService)
        .instance(w.project.id, w.instance.id);

      expect(detail?.behind).toEqual([2]);
      expect(repo.asked).toEqual([]);
    });

    it("asks the pusher about a done quest no set holds, and keeps its answers, with no repository to ask (#Q5186)", async ({
      expect,
    }) => {
      const w = await world();
      const live = alepha.inject(LiveQuestService);
      const repo = alepha.inject(CommitAncestryLookup) as TestAncestry;
      alepha.inject(TestRecordedCommits).recorded = [
        // Recorded after the push walked it: in the history, no set says so.
        {
          number: 2,
          shas: [sha("2")],
          completed: true,
          completedAt: "2026-11-03T00:00:00.000Z",
        },
        // On a branch the pushed commit does not hold.
        {
          number: 3,
          shas: [sha("3")],
          completed: true,
          completedAt: "2026-11-02T00:00:00.000Z",
        },
        // Named by the walk: in the set, never asked about.
        { number: 4, shas: [sha("4")], completed: true },
        // Not done, or still landing: nothing a copy waits for.
        { number: 5, shas: [sha("5")], completed: false },
        { number: 6, shas: [sha("6")], completed: true, landing: true },
      ];
      const pushed = await push(w, {
        commitSha: sha("a"),
        quests: { numbers: [4], complete: true },
        walked: [sha("a")],
      });
      // Newest done first.
      expect(pushed.pending).toEqual([sha("2"), sha("3")]);

      const kept = await alepha
        .inject(LiveQuestController)
        .recordCommitAncestors.fetch(
          {
            params: { projectId: w.project.id },
            body: {
              commitSha: sha("a"),
              checked: [sha("2"), sha("3"), sha("9")],
              ancestors: [sha("2")],
            },
          },
          { user: w.user },
        );
      // A sha recorded on no quest is not kept.
      expect(kept.data).toEqual({ kept: 2 });
      // An answer is never overwritten, and a commit with no set keeps none.
      const answer = async (commitSha: string) =>
        (
          await alepha.inject(LiveQuestController).recordCommitAncestors.fetch(
            {
              params: { projectId: w.project.id },
              body: { commitSha, checked: [sha("3")], ancestors: [sha("3")] },
            },
            { user: w.user },
          )
        ).data;
      expect(await answer(sha("a"))).toEqual({ kept: 0 });
      expect(await answer(sha("b"))).toEqual({ kept: 0 });

      await ran(w, { commitSha: sha("a"), at: "2026-11-01T00:00:00.000Z" });
      const detail = await live.instance(w.project.id, w.instance.id);
      expect(detail?.live).toEqual([2, 4]);
      expect(detail?.behind).toEqual([3]);
      expect(
        (await live.behindCounts(w.project.id, [w.instance.id])).get(
          w.instance.id,
        ),
      ).toBe(1);
      // Nothing asked of a repository the project does not have.
      expect(repo.asked).toEqual([]);

      // A second push of the same commit asks only what no answer covers.
      const again = await push(w, {
        commitSha: sha("a"),
        quests: { numbers: [4], complete: true },
        walked: [sha("a")],
      });
      expect(again.pending).toBeUndefined();
    });

    it("keeps a push's answers in one batched insert, skipping a pair answered meanwhile (#Q5783)", async ({
      expect,
    }) => {
      const w = await world();
      const seeds = "0123456789bcdef".split("");
      alepha.inject(TestRecordedCommits).recorded = seeds.map((seed, i) => ({
        number: 10 + i,
        shas: [sha(seed)],
        completed: true,
        completedAt: `2026-11-${String(10 + i).padStart(2, "0")}T00:00:00.000Z`,
      }));
      const pushed = await push(w, {
        commitSha: sha("a"),
        quests: { numbers: [], complete: true },
        walked: [sha("a")],
      });
      expect(pushed.pending).toHaveLength(seeds.length);

      // GitHub (or another push) answered one pair after this push asked:
      // its answer stays, and the push's own is skipped.
      const rows = alepha.inject(TestRows).ancestries;
      await rows.create({
        id: crypto.randomUUID(),
        projectId: w.project.id,
        headSha: sha("a"),
        commitSha: sha("5"),
        ancestor: false,
      });
      const ancestry = alepha.inject(
        CommitAncestryService,
      ) as TestCommitAncestry;
      ancestry.asked = seeds.map(sha);

      const violations = alepha.inject(RuntimeViolationRecorder);
      violations.clear();
      const kept = await alepha.inject(RuntimeRulesProvider).runUnit(
        {
          kind: "request",
          route: "/api/projects/:projectId/artifacts/ancestors",
        },
        () =>
          ancestry.keep(w.project.id, sha("a"), seeds.map(sha), seeds.map(sha)),
      );
      violations.expectNone();

      expect(kept).toBe(seeds.length - 1);
      const stored = await rows.findMany({
        where: { projectId: { eq: w.project.id }, headSha: { eq: sha("a") } },
      });
      expect(stored).toHaveLength(seeds.length);
      expect(stored.find((row) => row.commitSha === sha("5"))?.ancestor).toBe(
        false,
      );
      expect(
        stored
          .filter((row) => row.commitSha !== sha("5"))
          .every((row) => row.ancestor),
      ).toBe(true);
    });

    it("is not behind on a quest completed before the copy first deployed a commit", async ({
      expect,
    }) => {
      const w = await world();
      const live = alepha.inject(LiveQuestService);
      alepha.inject(TestRecordedCommits).recorded = [
        // Its sha is in no history: done before the copy existed, it is
        // nothing the copy was ever waiting for.
        {
          number: 1,
          shas: [sha("1")],
          completed: true,
          completedAt: "2026-10-01T00:00:00.000Z",
        },
        // Done after the first deployment, and not in the newest one.
        {
          number: 2,
          shas: [sha("2")],
          completed: true,
          completedAt: "2026-11-02T00:00:00.000Z",
        },
      ];
      await record(w.project.id, sha("a"), [4]);
      await record(w.project.id, sha("b"), [4, 5]);
      await ran(w, { commitSha: sha("a"), at: "2026-11-01T00:00:00.000Z" });
      await ran(w, { commitSha: sha("b"), at: "2026-11-03T00:00:00.000Z" });

      expect(
        (await live.instance(w.project.id, w.instance.id))?.behind,
      ).toEqual([2]);
      expect(
        (await live.behindCounts(w.project.id, [w.instance.id])).get(
          w.instance.id,
        ),
      ).toBe(1);
    });

    it("is unknown, never empty, for a copy that never deployed, a run from before the commit, or a commit with no set", async ({
      expect,
    }) => {
      const w = await world();
      const preEpic = await w.copy("staging");
      const noSet = await w.copy("preview");
      await ran(w, { instanceId: preEpic.id, at: "2026-11-01T00:00:00.000Z" });
      await ran(w, {
        instanceId: noSet.id,
        commitSha: sha("d"),
        at: "2026-11-01T00:00:00.000Z",
      });

      const states = await alepha.inject(LiveQuestService).states(w.project.id);
      const reasonOf = (id: string) =>
        states.find((state) => state.instanceId === id);

      expect(reasonOf(w.instance.id)).toMatchObject({
        state: "unknown",
        reason: "never-deployed",
      });
      expect(reasonOf(preEpic.id)).toMatchObject({
        state: "unknown",
        reason: "no-commit",
      });
      expect(reasonOf(noSet.id)).toMatchObject({
        state: "unknown",
        reason: "no-set",
      });
      const detail = await alepha
        .inject(LiveQuestService)
        .instance(w.project.id, preEpic.id);
      expect(detail?.live).toBeUndefined();
      expect(detail?.behind).toBeUndefined();
      expect(
        (await alepha.inject(LiveQuestService).projectLiveness(w.project.id))
          .settled,
      ).toBe(false);
    });

    it("shows a partial set's quests, but claims no behind and does not settle", async ({
      expect,
    }) => {
      const w = await world();
      alepha.inject(TestRecordedCommits).recorded = [
        { number: 2, shas: [sha("2")], completed: true },
      ];
      await record(w.project.id, sha("a"), [1], false);
      await ran(w, { commitSha: sha("a"), at: "2026-11-01T00:00:00.000Z" });

      const live = alepha.inject(LiveQuestService);
      const detail = await live.instance(w.project.id, w.instance.id);

      expect(detail).toMatchObject({ state: "partial", reason: "partial" });
      expect(detail?.live).toEqual([1]);
      expect(detail?.behind).toBeUndefined();
      expect((await live.whereLive(w.project.id, 1)).length).toBe(1);
      expect((await live.projectLiveness(w.project.id)).settled).toBe(false);
    });

    it("settles a project whose deployed copies all have a complete set, ignoring copies Lore never deployed", async ({
      expect,
    }) => {
      const w = await world();
      await w.copy("staging");
      await record(w.project.id, sha("a"), [1]);
      await ran(w, { commitSha: sha("a"), at: "2026-11-01T00:00:00.000Z" });

      const liveness = await alepha
        .inject(LiveQuestService)
        .projectLiveness(w.project.id);

      expect(liveness.settled).toBe(true);
      expect(liveness.live.get(1)).toHaveLength(1);
      expect(liveness.live.has(2)).toBe(false);
    });

    it("answers through the core registry, which is how Plan reads it", async ({
      expect,
    }) => {
      const w = await world();
      await record(w.project.id, sha("a"), [7]);
      await ran(w, { commitSha: sha("a"), at: "2026-11-01T00:00:00.000Z" });

      const registry = alepha.inject(LiveQuestRegistry);

      expect(await registry.whereLive(w.project.id, 7)).toHaveLength(1);
      expect(
        (await registry.projectLiveness(w.project.id))?.live.get(7),
      ).toHaveLength(1);
    });

    it("puts a behind count on each listed copy with a known set, and none on the others", async ({
      expect,
    }) => {
      const w = await world();
      alepha.inject(TestRecordedCommits).recorded = [
        { number: 1, shas: [sha("1")], completed: true },
        { number: 2, shas: [sha("2")], completed: true },
        { number: 3, shas: [sha("3")], completed: true },
      ];
      const preEpic = await w.copy("staging");
      await record(w.project.id, sha("a"), [1]);
      await ran(w, { commitSha: sha("a"), at: "2026-11-01T00:00:00.000Z" });
      await ran(w, { instanceId: preEpic.id, at: "2026-11-01T00:00:00.000Z" });

      const { items } = (
        await alepha
          .inject(AppController)
          .listApps.fetch(
            { params: { projectId: w.project.id } },
            { user: w.user },
          )
      ).data;

      const byEnv = new Map(items.map((it: any) => [it.env, it]));
      expect(byEnv.get("production")?.behind).toBe(2);
      expect(byEnv.get("staging")?.behind).toBeUndefined();
    });

    it("leaves behind out of a brief list, without reading a recorded commit", async ({
      expect,
    }) => {
      // #Q5169: the project loader lists the apps on every project switch,
      // and counting `behind` reads every quest with recorded commits.
      const w = await world();
      const commits = alepha.inject(TestRecordedCommits);
      commits.recorded = [
        { number: 1, shas: [sha("1")], completed: true },
        { number: 2, shas: [sha("2")], completed: true },
      ];
      await record(w.project.id, sha("a"), [1]);
      await ran(w, { commitSha: sha("a"), at: "2026-11-01T00:00:00.000Z" });
      const controller = alepha.inject(AppController);
      commits.reads = 0;

      const brief = (
        await controller.listApps.fetch(
          { params: { projectId: w.project.id }, query: { brief: true } },
          { user: w.user },
        )
      ).data;

      expect(commits.reads).toBe(0);
      expect(brief.items).toHaveLength(1);
      expect(brief.items[0]).not.toHaveProperty("behind");

      const full = (
        await controller.listApps.fetch(
          { params: { projectId: w.project.id } },
          { user: w.user },
        )
      ).data;

      expect(commits.reads).toBeGreaterThan(0);
      expect(full.items[0]?.behind).toBe(1);
    });

    it("serves an instance's live quests and a quest's copies over HTTP", async ({
      expect,
    }) => {
      const w = await world();
      await record(w.project.id, sha("a"), [7]);
      await ran(w, { commitSha: sha("a"), at: "2026-11-01T00:00:00.000Z" });
      const controller = alepha.inject(LiveQuestController);

      const instance = (
        await controller.getInstanceLiveQuests.fetch(
          { params: { projectId: w.project.id, instanceId: w.instance.id } },
          { user: w.user },
        )
      ).data;
      const quest = (
        await controller.getQuestLiveness.fetch(
          { params: { projectId: w.project.id, number: 7 } },
          { user: w.user },
        )
      ).data;

      expect(instance).toMatchObject({ state: "known", live: [7], behind: [] });
      expect(quest.settled).toBe(true);
      expect(quest.instances).toHaveLength(1);
    });

    it("batches appSetsOf and combined whole+app reads across 12 path-scoped apps without db.repeated-query (#Q5543)", async ({
      expect,
    }) => {
      const w = await world();
      const rows = alepha.inject(TestRows);
      const sets = alepha.inject(CommitQuestSetService);
      const live = alepha.inject(LiveQuestService);
      const rules = alepha.inject(RuntimeRulesProvider);
      const violations = alepha.inject(RuntimeViolationRecorder);
      rules.options.coldStart = false;

      const shaA = sha("a");
      const shaB = sha("b");

      await sets.record({
        projectId: w.project.id,
        commitSha: shaA,
        numbers: [1, 2, 3],
        walked: [shaA],
        complete: true,
      });
      await sets.record({
        projectId: w.project.id,
        commitSha: shaB,
        numbers: [1, 2, 3, 4],
        walked: [shaB],
        complete: true,
      });

      const appInstancesList: Array<{ id: string; app: string }> = [];
      for (let i = 1; i <= 12; i++) {
        const app = `svc-${i}`;
        const inst = await rows.instances.create({
          projectId: w.project.id,
          app,
          env: "production",
        });
        appInstancesList.push({ id: inst.id, app });
        // Record scoped sets on both shaA and shaB for every app.
        await sets.record({
          projectId: w.project.id,
          commitSha: shaA,
          scope: { app, paths: `apps/${app}` },
          numbers: [100 + i],
          walked: [shaA],
          complete: true,
        });
        await sets.record({
          projectId: w.project.id,
          commitSha: shaB,
          scope: { app, paths: `apps/${app}` },
          numbers: [100 + i, 200 + i],
          walked: [shaB],
          complete: true,
        });
        await ran(w, {
          instanceId: inst.id,
          commitSha: i % 2 === 0 ? shaB : shaA,
          at: "2026-11-01T00:00:00.000Z",
        });
      }

      // 1. appSetsOf across 12 distinct apps stays well under db.repeated-query
      //    and only returns requested (app, sha) pairs (not unrequested cross-product pairs).
      violations.clear();
      const pairs = appInstancesList.map((entry, idx) => ({
        app: entry.app,
        sha: idx % 2 === 0 ? shaA : shaB,
      }));
      const appSets = await rules.runUnit(
        { kind: "request", route: "test.appSetsOf" },
        () => sets.appSetsOf(w.project.id, pairs),
      );
      violations.expectNone("db.repeated-query");
      expect(appSets.size).toBe(12);
      expect(
        appSets.get(CommitQuestSetService.appKey("svc-1", shaA))?.numbers,
      ).toEqual(new Set([101]));
      // svc-1 on shaB exists in DB, but was NOT in `pairs`, so it must be excluded.
      expect(appSets.has(CommitQuestSetService.appKey("svc-1", shaB))).toBe(
        false,
      );
      expect(
        appSets.get(CommitQuestSetService.appKey("svc-2", shaB))?.numbers,
      ).toEqual(new Set([102, 202]));

      // 2. LiveQuestService.states and verificationLiveness combine whole-history
      //    and app-scoped reads into 1 query per phase across all 12 apps.
      violations.clear();
      const verification = await rules.runUnit(
        { kind: "job", route: "test.verificationLiveness" },
        () => live.verificationLiveness(w.project.id, [101, 202, 112]),
      );
      violations.expectNone("db.repeated-query");
      expect(verification.settled).toBe(true);
      expect(verification.byQuest.get(101)?.size).toBe(1);
      expect(verification.byQuest.get(202)?.size).toBe(1);
      expect(verification.byQuest.get(112)?.size).toBe(1);
    });

    it("evaluates linked commits on demand for history since, instance diffs, and verificationLivenessMany (#Q5737)", async ({
      expect,
    }) => {
      const w = await world();
      const live = alepha.inject(LiveQuestService);
      const repo = alepha.inject(CommitAncestryLookup) as TestAncestry;
      repo.connected = true;

      alepha.inject(TestRecordedCommits).recorded = [
        // Quest 1 owns sha("1"); quest 2 is linked after the fact to quest 1.
        { number: 1, shas: [sha("1")], completed: true },
        {
          number: 2,
          shas: [sha("1").slice(0, 9)],
          completed: true,
          linkedShas: [sha("1").slice(0, 9)],
        },
        // Quest 3 is linked by message to quest 4.
        {
          number: 3,
          shas: [sha("3")],
          completed: true,
          linkedShas: [sha("3")],
          linkedTo: [4],
        },
        // Quest 5 is discovered only through commit ancestry; quest 6 is linked to 5.
        { number: 5, shas: [sha("5")], completed: true },
        {
          number: 6,
          shas: [sha("5").slice(0, 9)],
          completed: true,
          linkedShas: [sha("5").slice(0, 9)],
        },
      ];

      await record(w.project.id, sha("a"), [10]);
      await record(w.project.id, sha("b"), [1, 10]);
      await record(w.project.id, sha("c"), [1, 2, 4, 10]);
      await record(w.project.id, sha("d"), [2, 4, 10]);
      await record(w.project.id, sha("e"), [4, 10]);
      await record(w.project.id, sha("f"), [1, 4, 10]);

      repo.history = new Set([`${sha("f")}:${sha("5")}`]);

      await ran(w, { commitSha: sha("a"), at: "2026-11-01T00:00:00.000Z" });
      await ran(w, { commitSha: sha("b"), at: "2026-11-02T00:00:00.000Z" });
      await ran(w, { commitSha: sha("c"), at: "2026-11-03T00:00:00.000Z" });
      await ran(w, { commitSha: sha("d"), at: "2026-11-04T00:00:00.000Z" });
      await ran(w, { commitSha: sha("e"), at: "2026-11-05T00:00:00.000Z" });
      await ran(w, { commitSha: sha("f"), at: "2026-11-06T00:00:00.000Z" });

      // Trigger background ancestry lookup and flush so quest 5 + linked 6 are cached.
      await live.verificationLiveness(w.project.id, [2, 3, 5, 6]);
      await alepha.inject(BackgroundTaskProvider).flush();

      const detail = await live.instance(w.project.id, w.instance.id);
      // Runs are newest first: [f, e, d, c, b, a].
      // f vs e: 1 added -> linked 2 also added.
      expect(detail?.runs[0]).toMatchObject({
        known: true,
        added: [1, 2],
        removed: [],
      });
      // e vs d: 2 removed (1 was already absent in d).
      expect(detail?.runs[1]).toMatchObject({
        known: true,
        added: [],
        removed: [2],
      });
      // d vs c: 1 removed, but 2 remains directly in d -> 2 must NOT be removed.
      expect(detail?.runs[2]).toMatchObject({
        known: true,
        added: [],
        removed: [1],
      });
      // c vs b: 4 added (+ linked 3); 2 was already live in b via 1 -> 2 must NOT be added.
      expect(detail?.runs[3]).toMatchObject({
        known: true,
        added: [3, 4],
        removed: [],
      });
      // b vs a: 1 added (+ linked 2).
      expect(detail?.runs[4]).toMatchObject({
        known: true,
        added: [1, 2],
        removed: [],
      });
      // a: oldest run.
      expect(detail?.runs[5]).toMatchObject({ known: false });

      // `since` for linked quests matches their unbroken live windows.
      expect((await live.whereLive(w.project.id, 2))[0]?.since).toBe(
        "2026-11-06T00:00:00.000Z",
      );
      expect((await live.whereLive(w.project.id, 3))[0]?.since).toBe(
        "2026-11-03T00:00:00.000Z",
      );

      // verificationLivenessMany matches both linked history `since` and ancestry-discovered quests.
      const verification = await live.verificationLivenessMany(
        new Map([[w.project.id, [2, 3, 5, 6]]]),
      );
      const proj = verification.get(w.project.id);
      expect(proj?.settled).toBe(true);
      expect(proj?.byQuest.get(2)?.get(w.instance.id)?.since).toBe(
        "2026-11-06T00:00:00.000Z",
      );
      expect(proj?.byQuest.get(3)?.get(w.instance.id)?.since).toBe(
        "2026-11-03T00:00:00.000Z",
      );
      expect(proj?.byQuest.get(5)?.has(w.instance.id)).toBe(true);
      expect(proj?.byQuest.get(6)?.has(w.instance.id)).toBe(true);
    });

    it("handles 500 large-bitmap historical deployments without blocking the event loop (#Q5737)", async ({
      expect,
    }) => {
      const w = await world();
      const rows = alepha.inject(TestRows);
      const live = alepha.inject(LiveQuestService);
      const rules = alepha.inject(RuntimeRulesProvider);
      const violations = alepha.inject(RuntimeViolationRecorder);
      rules.options.coldStart = false;

      // 5 carrying copies x 100 succeeded runs = 500 deployments across 500
      // distinct commits, each holding ~5,700 quests (mirroring production).
      const baseQuests = Array.from({ length: 5_700 }, (_, i) => i + 1);
      const linkedQuest = 6_200;
      const targetQuest = 5_750;
      alepha.inject(TestRecordedCommits).recorded = [
        { number: targetQuest, shas: [sha("1")], completed: true },
        {
          number: linkedQuest,
          shas: [sha("1").slice(0, 9)],
          completed: true,
          linkedShas: [sha("1").slice(0, 9)],
        },
      ];

      const copies = [w.instance];
      for (let i = 1; i < 5; i++) {
        copies.push(await w.copy(`env-${i}`));
      }

      // Build 500 distinct commit_quest_sets rows in bulk.
      const setRows: Array<{
        projectId: number;
        commitSha: string;
        app: string;
        quests: string;
        complete: boolean;
      }> = [];
      const deploymentRows: Array<Record<string, unknown>> = [];
      const encodedWithTarget = QuestBitmap.encode([
        ...baseQuests,
        targetQuest,
      ]);
      const encodedWithoutTarget = QuestBitmap.encode(baseQuests);
      const encodedLatest = QuestBitmap.encode([
        ...baseQuests,
        targetQuest,
        5_751,
      ]);

      for (const [copyIdx, copy] of copies.entries()) {
        for (let runIdx = 0; runIdx < 100; runIdx++) {
          const commitSha = (copyIdx * 100 + runIdx + 1)
            .toString(16)
            .padStart(40, "0");
          const quests =
            runIdx === 99
              ? encodedLatest
              : runIdx >= 50
                ? encodedWithTarget
                : encodedWithoutTarget;
          setRows.push({
            projectId: w.project.id,
            commitSha,
            app: "",
            quests,
            complete: true,
          });
          const at = new Date(
            Date.UTC(2026, 10, 1, copyIdx, runIdx),
          ).toISOString();
          deploymentRows.push({
            projectId: w.project.id,
            instanceId: copy.id,
            app: "my-app",
            tag: "latest",
            sha256: "e".repeat(64),
            status: "succeeded",
            commitSha,
            createdAt: at,
            finishedAt: at,
          });
        }
      }
      await rows.sets.createMany(setRows);
      await rows.deployments.createMany(deploymentRows as never);

      // Pure bitmap decode + membership + diff over all 500 rows stays in single-digit ms.
      const pureStart = performance.now();
      const decoded = setRows.map((r) => QuestBitmap.decodeBytes(r.quests));
      let hits = 0;
      for (const bytes of decoded) {
        if (QuestBitmap.has(bytes, targetQuest)) hits++;
      }
      const sampleDiff = QuestBitmap.diff(decoded[99]!, decoded[98]!);
      const pureElapsedMs = performance.now() - pureStart;
      expect(hits).toBe(250);
      expect(sampleDiff).toEqual({ added: [5_751], removed: [] });
      expect(pureElapsedMs).toBeLessThan(50);

      // End-to-end questLiveness, verificationLivenessMany, and instance diff
      // across all 500 historical deployments trigger no loop.blocked violation.
      // ServerEventLoopProbe stays off under test unless explicitly started.
      const probe = alepha.inject(ServerEventLoopProbe);
      let maxLagMs = 0;
      let lastTick = performance.now();
      const timer = setInterval(() => {
        const now = performance.now();
        maxLagMs = Math.max(maxLagMs, now - lastTick - 10);
        lastTick = now;
      }, 10);

      violations.clear();
      probe.start();
      try {
        // Yield once so the probe timer is armed before measuring.
        await new Promise((resolve) => setTimeout(resolve, 15));

        const liveness = await rules.runUnit(
          { kind: "request", route: "/mcp/tools/quest_get" },
          () => live.questLiveness(w.project.id, linkedQuest),
        );
        expect(liveness.settled).toBe(true);
        expect(liveness.instances).toHaveLength(5);
        for (const [copyIdx, copy] of copies.entries()) {
          expect(
            liveness.instances.find((it) => it.instanceId === copy.id)?.since,
          ).toBe(new Date(Date.UTC(2026, 10, 1, copyIdx, 50)).toISOString());
        }

        const verified = await rules.runUnit(
          { kind: "job", route: "errors.verify-live-quests" },
          () =>
            live.verificationLivenessMany(
              new Map([[w.project.id, [targetQuest, linkedQuest]]]),
            ),
        );
        expect(verified.get(w.project.id)?.byQuest.get(targetQuest)?.size).toBe(
          5,
        );
        expect(verified.get(w.project.id)?.byQuest.get(linkedQuest)?.size).toBe(
          5,
        );

        const detail = await rules.runUnit(
          { kind: "request", route: "/api/projects/live/instance" },
          () => live.instance(w.project.id, w.instance.id),
        );
        expect(detail?.runs[0]).toMatchObject({
          known: true,
          added: [5_751],
          removed: [],
        });
        // Run index 49 (runIdx 50 vs runIdx 49) added targetQuest and linkedQuest.
        expect(detail?.runs[49]).toMatchObject({
          known: true,
          added: [targetQuest, linkedQuest],
          removed: [],
        });

        // Allow one probe tick to observe any event-loop stall.
        await new Promise((resolve) => setTimeout(resolve, 25));
      } finally {
        probe.stop();
        clearInterval(timer);
      }
      violations.expectNone("loop.blocked");
      expect(maxLagMs).toBeLessThan(200);
    });
  });
});
