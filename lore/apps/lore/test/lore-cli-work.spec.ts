import { AlephaLoreCli } from "@alepha/lore/cli";
import { ProjectController } from "@lore/core/api";
import { EpicController, QuestController } from "@lore/plan/api";
import { QUEST_STATUSES_WITH_DRAFTS } from "@lore/plan/schemas";
import { Alepha, AlephaError, z } from "alepha";
import { ApiKeyController } from "alepha/api/keys";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import {
  CliProvider,
  CommandError,
  ConsoleOutputProvider,
  MemoryOutputProvider,
} from "alepha/command";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer, ServerProvider } from "alepha/server";
import { FileSystemProvider, MemoryFileSystemProvider } from "alepha/system";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";
import { createTestMemberByProjectId } from "./fixtures/entities.ts";

/**
 * `lore project`, `lore quest` and `lore folio` against the real Lore app,
 * over HTTP, with a real API key.
 *
 * The commands are thin: every one is a few existing actions called through
 * `$client`. So what can be wrong is what only the real server shows: the
 * status filter that drops an unknown value silently, the default page size,
 * a refusal's sentence and status, whether `metadata.links` survives
 * serialization, and the partial write a status read cannot see coming.
 *
 * ⚠️ Two containers, as in `release-cli-publish.spec.ts`: the CLI's `$env`
 * resolves `LORE_URL` when its container is created, and the server's port is
 * only known once the server has started.
 */
const userDataSchema = z.object({
  username: z.string(),
  email: z.email(),
});

const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };

type TestUser = { id: string; roles: string[] };

interface TestContext {
  alepha: Alepha;
  hostname: string;
  adminUserController: AdminUserController;
  apiKeyController: ApiKeyController;
  projectController: ProjectController;
  epicController: EpicController;
  questController: QuestController;
  fakeProvider: FakeProvider;
}

const setup = async (): Promise<TestContext> => {
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      SERVER_PORT: 0,
      DATABASE_URL: ":memory:",
    },
  });

  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(AlephaFake);
  bootLore(alepha);

  await alepha.start();

  return {
    alepha,
    hostname: alepha.inject(ServerProvider).hostname,
    adminUserController: alepha.inject(AdminUserController),
    apiKeyController: alepha.inject(ApiKeyController),
    projectController: alepha.inject(ProjectController),
    epicController: alepha.inject(EpicController),
    questController: alepha.inject(QuestController),
    fakeProvider: alepha.inject(FakeProvider),
  };
};

const createTestUser = async (ctx: TestContext): Promise<TestUser> => {
  const fakeUser = ctx.fakeProvider.generate(userDataSchema);
  const response = await ctx.adminUserController.createUser.fetch(
    { body: { ...fakeUser, roles: ["user"] } },
    { user: adminUser },
  );
  return { id: response.data.id, roles: response.data.roles };
};

const createApiKey = async (
  ctx: TestContext,
  user: TestUser,
): Promise<string> => {
  const response = await ctx.apiKeyController.createApiKey.fetch(
    { body: { name: "lore cli" } },
    { user },
  );
  return response.data.token;
};

/**
 * The CLI's own container, holding the key the way a shell holds
 * `LORE_API_KEY`. Never started: `run()` needs no lifecycle, and a started
 * `CliProvider` would read vitest's argv.
 *
 * Commands are found by path, `quest create` or `quest objective set`,
 * because `list`, `get`, `create` and `set` are each declared more than once.
 */
const cliFor = (ctx: TestContext, token: string, project: string) => {
  const cli = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      LORE_API_KEY: token,
      LORE_URL: ctx.hostname,
      LORE_PROJECT: project,
      HOME: "/nonexistent",
    },
  })
    .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
    .with({ provide: ConsoleOutputProvider, use: MemoryOutputProvider })
    .with(AlephaLoreCli);

  const out = cli.inject(MemoryOutputProvider);
  const fs = cli.inject(MemoryFileSystemProvider);

  const command = (path: string) => {
    const [subject, ...verbs] = path.split(" ");
    let found = cli
      .primitives<any>("$command")
      .find((it) => it.name === subject && it.hasChildren);
    for (const verb of verbs) {
      found = found?.children.find((it: any) => it.name === verb);
    }
    if (!found) {
      throw new AlephaError(`No command ${path}`);
    }
    return found;
  };

  /**
   * Run one command and hand back what it printed.
   */
  const run = async (path: string, argv: string[]): Promise<string> => {
    out.clear();
    await cli.inject(CliProvider).run(command(path), { argv, root: "/work" });
    return out.text;
  };

  /**
   * Run one command that must fail, and hand back the error and what it
   * printed before failing.
   */
  const fail = async (path: string, argv: string[]) => {
    out.clear();
    const error = await cli
      .inject(CliProvider)
      .run(command(path), { argv, root: "/work" })
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    return { error: error as CommandError | undefined, stdout: out.text };
  };

  return { cli, run, fail, fs };
};

describe("lore project, quest and folio, against Lore", () => {
  let ctx: TestContext;
  const clis: Alepha[] = [];

  beforeEach(async () => {
    ctx = await setup();
  });

  afterEach(async () => {
    for (const cli of clis.splice(0)) {
      await cli.stop();
    }
    await ctx.alepha.stop();
  });

  const ownProject = async (title = "Lore CLI") => {
    const owner = await createTestUser(ctx);
    const project = await ctx.projectController.createProject.fetch(
      { body: { title } },
      { user: owner },
    );
    const lore = cliFor(ctx, await createApiKey(ctx, owner), project.data.slug);
    clis.push(lore.cli);
    return { owner, project: project.data, lore };
  };

  it("creates, reads, lists and completes a quest", async () => {
    const { project, lore } = await ownProject();

    const created = JSON.parse(
      await lore.run("quest create", [
        "--title",
        "Fix the parser",
        "--area",
        "core",
        "--priority",
        "high",
        "--tag",
        "bug",
        "--tag",
        "cli",
        "--objective",
        "Write the spec",
        "--description=- a body that starts like a flag",
        "--output",
        "json",
      ]),
    );
    expect(created.shortId).toBeGreaterThan(0);
    expect(created.tags).toEqual(["bug", "cli"]);
    expect(created.description).toBe("- a body that starts like a flag");

    const shown = await lore.run("quest get", [`Q${created.shortId}`]);
    expect(shown).toContain(`Quest:`);
    expect(shown).toContain(`Q${created.shortId}`);
    expect(shown).toContain("[ ] 0  Write the spec");

    const listed = JSON.parse(
      await lore.run("quest list", ["--status", "todo", "--output", "json"]),
    );
    expect(listed.content.map((it: any) => it.shortId)).toContain(
      created.shortId,
    );
    expect(listed.page.totalElements).toBe(1);

    const human = await lore.run("quest list", ["--tag", "bug"]);
    expect(human).toContain(`Q${created.shortId}  Fix the parser`);

    // A status the action would drop in silence, listing everything, is
    // refused before any request.
    const stale = await lore.fail("quest list", ["--status", "accepted"]);
    expect(stale.error?.message).toContain("Invalid flag");

    // Completing a quest nobody accepted is the server's refusal, in its own
    // words, and exits 1.
    const early = await lore.fail("quest complete", [String(created.shortId)]);
    expect(early.error?.data.exitCode).toBe(1);
    expect(early.error?.message).toContain(`Project ${project.slug}:`);

    const accepted = JSON.parse(
      await lore.run("quest create", [
        "--title",
        "Ship it",
        "--area",
        "core",
        "--priority",
        "low",
        "--accept",
        "--output",
        "json",
      ]),
    );
    expect(accepted.acceptedAt).toBeTruthy();

    expect(
      await lore.run("quest complete", [
        `#Q${accepted.shortId}`,
        "--message",
        "Done.",
      ]),
    ).toBe(`Completed Q${accepted.shortId} Ship it`);

    const done = JSON.parse(
      await lore.run("quest get", [
        String(accepted.shortId),
        "--output",
        "json",
      ]),
    );
    expect(done.metadata.status).toBe("completed");
    expect(done.completionMessage).toBe("Done.");
    expect(done.comments).toEqual([]);
  });

  /**
   * The loop this repository asks of every session, run from a shell: create,
   * accept, tick one objective, waive another, complete with a commit, read
   * it all back.
   */
  it("runs the whole work loop from the shell", async () => {
    const { lore } = await ownProject();
    const created = JSON.parse(
      await lore.run("quest create", [
        "--title",
        "The loop",
        "--area",
        "core",
        "--priority",
        "medium",
        "--objective",
        "Write the code",
        "--objective",
        "Walk it in the live app",
        "--output",
        "json",
      ]),
    );
    const ref = `Q${created.shortId}`;
    const [done, manual] = created.objectives;

    // The branch of a run of several quests, and a name that is not one.
    const misnamed = await lore.fail("quest accept", [ref, "--branch", "main"]);
    expect(misnamed.error?.message).toContain('on branch "main"');
    expect(
      await lore.run("quest accept", [ref, "--branch", "b/a29fd8c1"]),
    ).toBe(`Accepted ${ref} The loop`);
    expect(
      JSON.parse(await lore.run("quest get", [ref, "--output", "json"]))
        .metadata.branch,
    ).toBe("b/a29fd8c1");
    expect(await lore.run("quest get", [ref])).toMatch(/Branch:\s+b\/a29fd8c1/);

    // Ticking needs an in-progress quest, and an unknown id is refused with
    // the ids the quest has.
    const unknown = await lore.fail("quest objective set", [
      ref,
      "--objective",
      "9",
    ]);
    expect(unknown.error?.name).toBe("USAGE");
    expect(unknown.error?.message).toContain(`${done.id} (Write the code)`);

    expect(
      await lore.run("quest objective set", [
        ref,
        "--objective",
        String(done.id),
      ]),
    ).toBe(`Ticked objective ${done.id} of ${ref}: Write the code`);

    // A retry after a dropped response must not untick what it ticked:
    // `completeObjective` flips, so the command reads first.
    expect(
      await lore.run("quest objective set", [
        ref,
        "--objective",
        String(done.id),
      ]),
    ).toBe(`Objective ${done.id} of ${ref} is already ticked: Write the code`);

    const badWaive = await lore.fail("quest complete", [
      ref,
      "--waive",
      "no-equals-sign",
    ]);
    expect(badWaive.error?.name).toBe("USAGE");
    const badSha = await lore.fail("quest complete", [
      ref,
      "--commit",
      "not-a-sha",
    ]);
    expect(badSha.error?.name).toBe("USAGE");

    expect(
      await lore.run("quest complete", [
        ref,
        "--message",
        "Shipped.",
        "--waive",
        `${manual.id}=manual, the owner walks it`,
        "--commit",
        "1a2b3c4d",
      ]),
    ).toBe(`Completed ${ref} The loop`);

    const read = JSON.parse(
      await lore.run("quest get", [ref, "--output", "json"]),
    );
    expect(read.metadata.status).toBe("completed");
    expect(read.objectives.find((it: any) => it.id === done.id).completed).toBe(
      true,
    );
    expect(
      read.objectives.find((it: any) => it.id === manual.id).waivedReason,
    ).toBe("manual, the owner walks it");
    expect(read.commits.map((it: any) => it.sha)).toEqual(["1a2b3c4d"]);

    const human = await lore.run("quest get", [ref]);
    expect(human).toContain(`[x] ${done.id}  Write the code`);
    expect(human).toContain(
      `[-] ${manual.id}  Walk it in the live app (waived: manual, the owner walks it)`,
    );
  });

  it("updates only the fields it is given, and refuses when it is given none", async () => {
    const { lore } = await ownProject();
    const created = JSON.parse(
      await lore.run("quest create", [
        "--title",
        "Before",
        "--area",
        "core",
        "--priority",
        "low",
        "--tag",
        "old",
        "--output",
        "json",
      ]),
    );

    expect(
      await lore.run("quest update", [
        `Q${created.shortId}`,
        "--title",
        "After",
        "--tag",
        "new",
      ]),
    ).toBe(
      `Updated Q${created.shortId}: title, tags\n  title: Before -> After\n  tags: +new\n  tags: -old`,
    );

    const after = JSON.parse(
      await lore.run("quest get", [`Q${created.shortId}`, "--output", "json"]),
    );
    expect(after.title).toBe("After");
    expect(after.tags).toEqual(["new"]);
    expect(after.priority).toBe("low");

    const nothing = await lore.fail("quest update", [`Q${created.shortId}`]);
    expect(nothing.error?.name).toBe("USAGE");
  });

  it("lists the loose quests, and those of several epics", async () => {
    const { owner, project, lore } = await ownProject();
    const epic = async (title: string) =>
      (
        await ctx.epicController.createEpic.fetch(
          { params: { projectId: project.id }, body: { title } },
          { user: owner },
        )
      ).data;
    const first = await epic("First epic");
    const second = await epic("Second epic");
    const quest = async (title: string, epicNumber?: number) =>
      JSON.parse(
        await lore.run("quest create", [
          "--title",
          title,
          "--area",
          "core",
          "--priority",
          "low",
          ...(epicNumber ? ["--epic", String(epicNumber)] : []),
          "--output",
          "json",
        ]),
      ).shortId as number;
    const inFirst = await quest("In the first", first.number);
    const inSecond = await quest("In the second", second.number);
    const loose = await quest("Under no epic");

    const listed = async (argv: string[]) =>
      JSON.parse(await lore.run("quest list", [...argv, "--output", "json"]))
        .content.map((it: any) => it.shortId)
        .sort((a: number, b: number) => a - b);

    expect(await listed(["--loose"])).toEqual([loose]);
    expect(
      await listed([
        "--epic",
        `E${first.number}`,
        "--epic",
        `${second.number}`,
      ]),
    ).toEqual([inFirst, inSecond]);
    expect(await listed(["--epic", `E${second.number}`, "--loose"])).toEqual([
      inSecond,
      loose,
    ]);
  });

  it("refuses before writing when the epic's status already says no", async () => {
    const { owner, project, lore } = await ownProject();
    const draft = await ctx.epicController.createEpic.fetch(
      { params: { projectId: project.id }, body: { title: "A draft epic" } },
      { user: owner },
    );

    const refused = await lore.fail("quest create", [
      "--title",
      "Too early",
      "--area",
      "core",
      "--priority",
      "low",
      "--epic",
      `E${draft.data.number}`,
      "--accept",
    ]);

    expect(refused.error?.data.exitCode).toBe(1);
    expect(refused.error?.message).toContain("Nothing written");
    expect(refused.stdout).toBe("");
    const quests = await ctx.questController.getQuests.fetch(
      {
        params: { projectId: project.id },
        query: { status: QUEST_STATUSES_WITH_DRAFTS },
      },
      { user: owner },
    );
    expect(quests.data.content).toHaveLength(0);
  });

  /**
   * The draft status from the shell (#Q4379, epic #E178): `--draft` files
   * one, `--status draft` lists it, `ready` and `draft` move a loose quest,
   * and what a draft refuses is the server's sentence, naming the command.
   */
  it("files a draft, lists it by status, and marks it ready and back", async () => {
    const { project, owner, lore } = await ownProject("Drafts");
    const flagsOf = (title: string) => [
      "--title",
      title,
      "--area",
      "core",
      "--priority",
      "low",
    ];

    // Refused before any request, in the "Nothing written" voice.
    const both = await lore.fail("quest create", [
      ...flagsOf("Both"),
      "--draft",
      "--accept",
    ]);
    expect(both.error?.name).toBe("USAGE");
    expect(both.error?.message).toContain("Nothing written");
    expect(both.stdout).toBe("");

    const created = JSON.parse(
      await lore.run("quest create", [
        ...flagsOf("Found in passing"),
        "--draft",
        "--output",
        "json",
      ]),
    );
    expect(created.metadata.status).toBe("draft");
    const ref = `Q${created.shortId}`;
    expect(
      await lore.run("quest create", [...flagsOf("Later"), "--draft"]),
    ).toContain(", as a draft");

    // Left out by default, listed by name, and shown as what it is.
    expect(await lore.run("quest list", [])).not.toContain(ref);
    const drafts = await lore.run("quest list", ["--status", "draft"]);
    expect(drafts).toContain(`${ref}  Found in passing`);
    expect(drafts).toContain("draft");
    const listed = JSON.parse(
      await lore.run("quest list", ["--status", "draft", "--output", "json"]),
    );
    expect(listed.content.map((it: any) => it.metadata.status)).toEqual([
      "draft",
      "draft",
    ]);
    expect(await lore.run("quest get", [ref])).toMatch(/Status:\s+draft/);

    // Accept and hold print the server's sentence, which names the command.
    const accept = await lore.fail("quest accept", [ref]);
    expect(accept.error?.data.exitCode).toBe(1);
    expect(accept.error?.message).toContain(
      "it is a draft, not ready to be taken. Mark it ready first (quest_ready, lore quest ready",
    );
    const hold = await lore.fail("quest hold", [ref, "--reason", "Waiting"]);
    expect(hold.error?.message).toContain("lore quest ready");

    expect(await lore.run("quest ready", [ref])).toBe(
      `Marked ready ${ref} Found in passing`,
    );
    const ready = JSON.parse(
      await lore.run("quest get", [ref, "--output", "json"]),
    );
    expect(ready.metadata.status).toBe("todo");
    expect(ready.readyAt).toBeTruthy();
    expect(await lore.run("quest get", [ref])).toContain("Ready:");
    expect(await lore.run("quest list", [])).toContain(ref);

    expect(await lore.run("quest draft", [ref])).toBe(
      `Marked draft ${ref} Found in passing`,
    );
    const back = JSON.parse(
      await lore.run("quest draft", [ref, "--output", "json"]),
    );
    expect(back.metadata.status).toBe("draft");

    // An accepted quest cannot go back to draft: the server says why.
    const taken = JSON.parse(
      await lore.run("quest create", [
        ...flagsOf("Taken"),
        "--accept",
        "--output",
        "json",
      ]),
    );
    const refused = await lore.fail("quest draft", [`Q${taken.shortId}`]);
    expect(refused.error?.data.exitCode).toBe(1);
    expect(refused.error?.message).toContain('it is "in_progress"');

    const stored = await ctx.questController.getQuestByShortId.fetch(
      { params: { projectId: project.id, shortId: created.shortId } },
      { user: owner },
    );
    expect(stored.data.draftAt).toBeTruthy();
  });

  it("leaves an epic's drafts to the epic, and refuses --draft into a ready one before writing", async () => {
    const { owner, project, lore } = await ownProject("Epic drafts");
    const epic = async (title: string) =>
      (
        await ctx.epicController.createEpic.fetch(
          { params: { projectId: project.id }, body: { title } },
          { user: owner },
        )
      ).data;
    const draftEpic = await epic("Still specified");
    const readyEpic = await epic("Specified");
    await ctx.epicController.setEpicStatus.fetch(
      { params: { id: readyEpic.id }, body: { status: "ready" } },
      { user: owner },
    );
    const flagsOf = (title: string) => [
      "--title",
      title,
      "--area",
      "core",
      "--priority",
      "low",
    ];

    const filed = JSON.parse(
      await lore.run("quest create", [
        ...flagsOf("Filed"),
        "--epic",
        `E${draftEpic.number}`,
        "--output",
        "json",
      ]),
    );
    const ref = `Q${filed.shortId}`;
    // `--epic` returns the epic's drafts with no status.
    const inEpic = JSON.parse(
      await lore.run("quest list", [
        "--epic",
        `E${draftEpic.number}`,
        "--output",
        "json",
      ]),
    );
    expect(inEpic.content.map((it: any) => it.metadata.status)).toEqual([
      "draft",
    ]);

    // The server's refusal, as it is: it names the epic and the command.
    for (const verb of ["quest ready", "quest draft"]) {
      const refused = await lore.fail(verb, [ref]);
      expect(refused.error?.data.exitCode).toBe(1);
      expect(refused.error?.message).toContain(
        `it belongs to Epic #E${draftEpic.number}`,
      );
      expect(refused.error?.message).toContain("lore epic set status");
    }
    const accept = await lore.fail("quest accept", [ref]);
    expect(accept.error?.message).toContain(`#E${draftEpic.number}`);

    // `--draft` into a ready epic: nothing written.
    const refused = await lore.fail("quest create", [
      ...flagsOf("Too ready"),
      "--epic",
      `E${readyEpic.number}`,
      "--draft",
    ]);
    expect(refused.error?.data.exitCode).toBe(1);
    expect(refused.error?.message).toContain(
      `Nothing written: E${readyEpic.number} is ready`,
    );
    // Into a draft epic it is welcome, and a draft either way.
    const welcome = JSON.parse(
      await lore.run("quest create", [
        ...flagsOf("Welcome"),
        "--epic",
        `E${draftEpic.number}`,
        "--draft",
        "--output",
        "json",
      ]),
    );
    expect(welcome.metadata.status).toBe("draft");

    // Moved into the ready epic, the quest says what it became.
    expect(
      await lore.run("quest update", [ref, "--epic", `E${readyEpic.number}`]),
    ).toBe(
      `Updated ${ref}: epic; now todo\n  epic: #E${draftEpic.number} -> #E${readyEpic.number}`,
    );

    const quests = await ctx.questController.getQuests.fetch(
      {
        params: { projectId: project.id },
        query: { status: QUEST_STATUSES_WITH_DRAFTS },
      },
      { user: owner },
    );
    expect(quests.data.content.map((it) => it.title).sort()).toEqual([
      "Filed",
      "Welcome",
    ]);
  });

  /**
   * The partial write a status read cannot see: the epic is ready, so the
   * attach goes through, but its predecessor is not completed, so the accept
   * is refused. The quest exists, stdout carries it, and the exit is 1.
   */
  it("prints what it created and exits 1 when the accept is refused after the write", async () => {
    const { owner, project, lore } = await ownProject();
    const first = await ctx.epicController.createEpic.fetch(
      { params: { projectId: project.id }, body: { title: "Comes first" } },
      { user: owner },
    );
    const second = await ctx.epicController.createEpic.fetch(
      {
        params: { projectId: project.id },
        body: { title: "Comes second", dependsOn: first.data.id },
      },
      { user: owner },
    );
    await ctx.epicController.setEpicStatus.fetch(
      { params: { id: second.data.id }, body: { status: "ready" } },
      { user: owner },
    );

    const partial = await lore.fail("quest create", [
      "--title",
      "Blocked",
      "--area",
      "core",
      "--priority",
      "low",
      "--epic",
      String(second.data.number),
      "--accept",
      "--output",
      "json",
    ]);

    const printed = JSON.parse(partial.stdout);
    expect(printed.shortId).toBeGreaterThan(0);
    expect(partial.error?.data.exitCode).toBe(1);
    expect(partial.error?.message).toContain(
      `Created Q${printed.shortId}, but did not accept it:`,
    );

    const stored = await ctx.questController.getQuestByShortId.fetch(
      { params: { projectId: project.id, shortId: printed.shortId } },
      { user: owner },
    );
    expect(stored.data.epicId).toBe(second.data.id);
    expect(stored.data.acceptedAt).toBeFalsy();
  });

  it("answers a stranger's key as for an unknown project, naming it", async () => {
    // A non-member gets the same 404 as a slug nobody owns (#Q3649), so the
    // key cannot tell an invite-only project from a missing one.
    const { project } = await ownProject();
    const stranger = await createTestUser(ctx);
    const key = await createApiKey(ctx, stranger);
    const lore = cliFor(ctx, key, project.slug);
    clis.push(lore.cli);

    const refused = await lore.fail("quest list", []);
    const unknown = cliFor(ctx, key, "nobody-owns-this");
    clis.push(unknown.cli);
    const missing = await unknown.fail("quest list", []);

    expect(refused.error?.data.exitCode).toBe(1);
    expect(refused.error?.message).toContain(`Project ${project.slug}:`);
    expect(refused.error?.message).toContain("Project not found");
    expect(missing.error?.data.exitCode).toBe(1);
    expect(
      missing.error?.message.replace("nobody-owns-this", project.slug),
    ).toBe(refused.error?.message);
  });

  it("exits 1 on a quest that does not exist", async () => {
    const { lore } = await ownProject();

    const missing = await lore.fail("quest get", ["Q999"]);

    expect(missing.error?.data.exitCode).toBe(1);
  });

  it("creates a folio from a file, filed under an epic, and reads it back with its links", async () => {
    const { owner, project, lore } = await ownProject();
    const epic = await ctx.epicController.createEpic.fetch(
      { params: { projectId: project.id }, body: { title: "Knowledge" } },
      { user: owner },
    );
    const quest = JSON.parse(
      await lore.run("quest create", [
        "--title",
        "Linked",
        "--area",
        "core",
        "--priority",
        "low",
        "--output",
        "json",
      ]),
    );
    await lore.fs.writeFile(
      "/work/plan.md",
      `## Plan\n\nSee [[#Q${quest.shortId}]].`,
    );

    const created = await lore.run("folio create", [
      "--title",
      "The plan",
      "--summary",
      "What we will do.",
      "--content",
      "@plan.md",
      "--epic",
      `E${epic.data.number}`,
    ]);
    expect(created).toMatch(/^Created F\d+ The plan, filed under E\d+$/);
    const shortId = Number(/F(\d+)/.exec(created)?.[1]);

    const folio = JSON.parse(
      await lore.run("folio get", [
        `F${shortId}`,
        "--links",
        "--output",
        "json",
      ]),
    );
    expect(folio.content).toBe(`## Plan\n\nSee [[#Q${quest.shortId}]].`);
    expect(folio.epicId).toBe(epic.data.id);
    expect(
      folio.metadata.links.outbound.map((it: any) => `${it.kind}${it.shortId}`),
    ).toEqual([`quest${quest.shortId}`]);

    const human = await lore.run("folio get", [String(shortId), "--links"]);
    expect(human).toContain("## Plan");
    expect(human).toContain(`Q${quest.shortId}  Linked`);

    const listed = await lore.run("folio list", [
      "--epic",
      String(epic.data.number),
    ]);
    expect(listed).toContain(`F${shortId}  The plan`);
  });

  it("lists the caller's projects and shows one with its areas", async () => {
    const { project, lore } = await ownProject("Project Info");
    await lore.run("quest create", [
      "--title",
      "Seed an area",
      "--area",
      "docs",
      "--priority",
      "low",
    ]);

    expect(await lore.run("project list", [])).toContain(project.slug);

    const info = JSON.parse(
      await lore.run("project info", ["--output", "json"]),
    );
    expect(info.slug).toBe(project.slug);
    expect(info.areas.map((area: any) => area.name)).toContain("docs");
    expect(info.rank).toBeTruthy();

    const human = await lore.run("project info", ["-p", project.slug]);
    expect(human).toContain("Rank:");
    expect(human).toContain("docs  (1 open of 1)");
  });

  const newQuest = async (lore: { run: any }, title = "A quest") =>
    JSON.parse(
      await lore.run("quest create", [
        "--title",
        title,
        "--area",
        "core",
        "--priority",
        "low",
        "--output",
        "json",
      ]),
    ).shortId as number;

  const newFolio = async (lore: { run: any }, title = "A folio") =>
    JSON.parse(
      await lore.run("folio create", [
        "--title",
        title,
        "--summary",
        "The summary.",
        "--content",
        "Alpha body",
        "--output",
        "json",
      ]),
    ).shortId as number;

  it("walks an epic from draft to delete", async () => {
    const { lore } = await ownProject("Epics");

    const first = JSON.parse(
      await lore.run("epic create", [
        "--title",
        "First epic",
        "--description",
        "The plan",
        "--output",
        "json",
      ]),
    );
    expect(first.status).toBe("draft");

    const second = await lore.run("epic create", [
      "--title",
      "Second epic",
      "--depends-on",
      `E${first.number}`,
    ]);
    expect(second).toContain("as a draft");

    expect(await lore.run("epic list", [])).toContain(
      `E${first.number}  First epic`,
    );

    await lore.run("epic update", [
      `${first.number}`,
      "--title",
      "Renamed epic",
    ]);
    await lore.run("epic set status", [
      `E${first.number}`,
      "--status",
      "ready",
    ]);
    const read = await lore.run("epic get", [`E${first.number}`]);
    expect(read).toContain("Renamed epic");
    expect(read).toContain("ready");
    expect(read).toContain("The plan");

    await lore.run("epic shelve", [`E${first.number}`]);
    expect(await lore.run("epic get", [`E${first.number}`])).toContain(
      "shelved",
    );
    await lore.run("epic unshelve", [`E${first.number}`]);

    const refused = await lore.fail("epic delete", [`E${first.number}`]);
    expect(refused.error?.message).toContain("--yes");
    expect(await lore.run("epic list", [])).toContain("Renamed epic");

    await lore.run("epic delete", [`E${first.number}`, "--yes"]);
    expect(await lore.run("epic list", [])).not.toContain("Renamed epic");
  });

  it("files a review from a file, answers it by number, and shows it on epic get", async () => {
    const { lore } = await ownProject("Reviews");
    const epic = JSON.parse(
      await lore.run("epic create", [
        "--title",
        "Reviewed",
        "--output",
        "json",
      ]),
    );
    await lore.fs.writeFile(
      "/work/review.json",
      JSON.stringify([
        {
          kind: "question",
          title: "Which table?",
          suggestions: [{ label: "One", cost: "a rebuild" }, { label: "Two" }],
          recommended: 1,
        },
        { kind: "question", title: "Notify anyone?" },
        { kind: "decision", title: "Keep the name." },
      ]),
    );

    const filed = await lore.run("epic review create", [
      `E${epic.number}`,
      "--summary",
      "Two questions",
      "--items",
      "@review.json",
    ]);
    expect(filed).toContain(`Filed a review of E${epic.number}, 3 items`);
    expect(filed).toContain("Which table?");

    // The open questions never block the move; the line names them.
    expect(
      await lore.run("epic set status", [
        `E${epic.number}`,
        "--status",
        "ready",
      ]),
    ).toContain(
      `E${epic.number} is now ready, with 2 review questions still open`,
    );

    const before = await lore.run("epic get", [`E${epic.number}`]);
    expect(before).toContain("Open review questions");
    expect(before).toContain("1. Which table?");
    expect(before).toContain("1* Two");

    expect(
      await lore.run("epic review answer", [
        `E${epic.number}`,
        "--item",
        "1",
        "--suggestion",
        "1",
      ]),
    ).toContain(`Item 1 of E${epic.number} is answered`);
    await lore.run("epic review answer", [
      `E${epic.number}`,
      "--item",
      "2",
      "--waive",
    ]);
    expect(
      await lore.run("epic review answer", [
        `E${epic.number}`,
        "--item",
        "3",
        "--answer",
        "Rename it.",
      ]),
    ).toContain("decision 4 replaces it");

    const after = await lore.run("epic get", [`E${epic.number}`]);
    expect(after).not.toContain("Open review questions");
    expect(after).toContain("1. Which table? Answer: Two");
    expect(after).toContain("4. decision: Rename it.");

    const bad = await lore.fail("epic review create", [
      `E${epic.number}`,
      "--items",
      "{}",
    ]);
    expect(bad.error?.message).toContain("--items must be a JSON array");
  });

  it("moves a quest in and out of an epic, and sets its predecessor", async () => {
    const { lore } = await ownProject("Moves");
    const before = await newQuest(lore, "Goes first");
    const after = await newQuest(lore, "Goes after");
    const epic = JSON.parse(
      await lore.run("epic create", ["--title", "An epic", "--output", "json"]),
    );

    await lore.run("quest update", [
      `Q${after}`,
      "--epic",
      `E${epic.number}`,
      "--depends-on",
      `Q${before}`,
    ]);

    const filed = JSON.parse(
      await lore.run("quest get", [`Q${after}`, "--output", "json"]),
    );
    expect(filed.epicId).toBe(epic.id);
    expect(filed.dependsOn).toBeTruthy();

    await lore.run("quest update", [`Q${after}`, "--epic", "0"]);
    const out = JSON.parse(
      await lore.run("quest get", [`Q${after}`, "--output", "json"]),
    );
    expect(out.epicId ?? null).toBeNull();
  });

  it("assigns a quest to a member by handle, which starts nothing (#Q4819)", async () => {
    const { project, lore } = await ownProject("Assign");
    const member = await ctx.adminUserController.createUser.fetch(
      {
        body: {
          username: "alice",
          email: "alice@example.app",
          roles: ["user"],
        },
      },
      { user: adminUser },
    );
    await createTestMemberByProjectId(ctx.alepha, project.id, member.data.id);

    const info = JSON.parse(
      await lore.run("project info", ["--output", "json"]),
    );
    expect(
      info.members.find((it: any) => it.username === "alice")?.assignable,
    ).toBe(true);
    expect(await lore.run("project info", [])).toContain("@alice");

    const ref = `Q${await newQuest(lore)}`;
    await lore.run("quest assign", [ref, "@alice"]);
    const assigned = JSON.parse(
      await lore.run("quest get", [ref, "--output", "json"]),
    );
    expect(assigned.acceptedBy).toBe(member.data.id);
    expect(assigned.metadata.status).toBe("todo");

    // Only its assignee starts it.
    const refused = await lore.fail("quest accept", [ref]);
    expect(refused.error?.message).toContain("@alice");

    const unknown = await lore.fail("quest assign", [ref, "bob"]);
    expect(unknown.error?.message).toContain(
      "No member of this project is named bob",
    );

    const created = JSON.parse(
      await lore.run("quest create", [
        "--title",
        "Hers from the start",
        "--area",
        "core",
        "--priority",
        "low",
        "--assignee",
        "alice",
        "--output",
        "json",
      ]),
    );
    expect(created.acceptedBy).toBe(member.data.id);
    expect(created.acceptedAt).toBeFalsy();

    const both = await lore.fail("quest create", [
      "--title",
      "Refused",
      "--area",
      "core",
      "--priority",
      "low",
      "--assignee",
      "alice",
      "--accept",
    ]);
    expect(both.error?.message).toContain("Nothing written");
  });

  it("stops a quest and keeps its assignee with --keep-assignee (#Q4819)", async () => {
    const { owner, lore } = await ownProject("Stop");
    const ref = `Q${await newQuest(lore)}`;
    await lore.run("quest accept", [ref]);

    expect(
      await lore.run("quest unassign", [ref, "--keep-assignee"]),
    ).toContain("Stopped");
    const stopped = JSON.parse(
      await lore.run("quest get", [ref, "--output", "json"]),
    );
    expect(stopped.acceptedBy).toBe(owner.id);
    expect(stopped.acceptedAt).toBeFalsy();
  });

  it("comments, records a commit, holds, shelves and deletes a quest", async () => {
    const { lore } = await ownProject("Quest verbs");
    const shortId = await newQuest(lore);
    const ref = `Q${shortId}`;

    await lore.run("quest comment add", [ref, "--body", "A human note"]);
    await lore.run("quest comment add", [
      ref,
      "--body",
      "An agent note",
      "--as",
      "claude-code",
    ]);
    const discussion = await lore.run("quest get", [ref]);
    expect(discussion).toContain("A human note");
    expect(discussion).toContain("An agent note");
    expect(discussion).toContain("(agent: claude-code)");

    await lore.run("quest commit add", [
      ref,
      "--sha",
      "1a2b3c4",
      "--message",
      "the fix",
    ]);
    expect(await lore.run("quest get", [ref])).toContain("the fix");

    await lore.run("quest accept", [ref]);
    await lore.run("quest hold", [ref, "--reason", "Waiting on a key"]);
    const held = JSON.parse(
      await lore.run("quest get", [ref, "--output", "json"]),
    );
    expect(held.metadata.status).toBe("on_hold");
    await lore.run("quest unhold", [ref]);
    await lore.run("quest unassign", [ref]);

    await lore.run("quest shelve", [ref]);
    expect(await lore.run("quest list", ["--status", "shelved"])).toContain(
      ref,
    );
    await lore.run("quest unshelve", [ref]);

    const refused = await lore.fail("quest delete", [ref]);
    expect(refused.error?.message).toContain("--yes");

    await lore.run("quest delete", [ref, "--yes"]);
    expect(await lore.run("quest list", [])).not.toContain(ref);
  });

  it("lists the tags a project uses", async () => {
    const { lore } = await ownProject("Tags");
    await lore.run("quest create", [
      "--title",
      "Tagged",
      "--area",
      "core",
      "--priority",
      "low",
      "--tag",
      "bug",
    ]);

    expect(await lore.run("quest tags", [])).toContain("bug");
  });

  it("updates, searches, reverts and deletes a folio", async () => {
    const { lore } = await ownProject("Folio verbs");
    const shortId = await newFolio(lore);
    const ref = `F${shortId}`;

    await lore.run("folio update", [
      ref,
      "--content",
      "Bravo body",
      "--summary",
      "A new summary.",
      "--pinned",
    ]);
    const updated = await lore.run("folio get", [ref]);
    expect(updated).toContain("Bravo body");
    expect(updated).toContain("Pinned:");

    expect(await lore.run("folio search", ["bravo"])).toContain("Bravo body");

    // One revision: edits this close together coalesce into the same row.
    const revisions = JSON.parse(
      await lore.run("folio history", [ref, "--output", "json"]),
    );
    expect(revisions[0].contentSnapshot).toContain("Bravo body");
    expect(await lore.run("folio history", [ref])).toContain(revisions[0].id);

    expect(
      await lore.run("folio revert", [ref, "--revision", revisions[0].id]),
    ).toContain(`Reverted ${ref}`);

    const refused = await lore.fail("folio delete", [ref]);
    expect(refused.error?.message).toContain("--yes");

    await lore.run("folio delete", [ref, "--yes"]);
    expect(await lore.run("folio list", [])).not.toContain(ref);
  });

  it("files a folio under an epic and takes it out, with no revision", async () => {
    const { lore } = await ownProject("Folio epics");
    const shortId = await newFolio(lore);
    const epic = JSON.parse(
      await lore.run("epic create", ["--title", "An epic", "--output", "json"]),
    );

    await lore.run("folio update", [
      `F${shortId}`,
      "--epic",
      `E${epic.number}`,
    ]);
    expect(await lore.run("epic get", [`E${epic.number}`])).toContain(
      `F${shortId}`,
    );

    await lore.run("folio update", [`F${shortId}`, "--epic", "0"]);
    expect(await lore.run("epic get", [`E${epic.number}`])).not.toContain(
      `F${shortId}`,
    );
  });

  it("reads a quest's attachment, and manages a folio's", async () => {
    const { lore } = await ownProject("Attachments");
    const quest = await newQuest(lore);
    const folio = await newFolio(lore);
    await lore.fs.writeFile("/work/note.txt", "Hello from a file");

    await lore.run("attachments push", ["note.txt", "--quest", `${quest}`]);
    const read = JSON.parse(
      await lore.run("quest get", [`Q${quest}`, "--output", "json"]),
    );
    const file = read.attachments[0];
    expect(file.name).toBe("note.txt");

    expect(
      await lore.run("quest attachment get", [
        `Q${quest}`,
        "--attachment",
        file.fileId,
      ]),
    ).toContain("Hello from a file");

    await lore.run("quest attachment get", [
      `Q${quest}`,
      "--attachment",
      file.fileId,
      "--out",
      "saved.txt",
    ]);
    expect(lore.fs.wasWritten("/work/saved.txt")).toBe(true);

    await lore.run("attachments push", ["note.txt", "--folio", `${folio}`]);
    expect(await lore.run("folio attachment list", [`F${folio}`])).toContain(
      "A1  note.txt",
    );

    await lore.run("folio attachment rename", ["A1", "--name", "renamed.txt"]);
    expect(await lore.run("folio attachment list", [`F${folio}`])).toContain(
      "A1  renamed.txt",
    );

    const refused = await lore.fail("folio attachment delete", ["A1"]);
    expect(refused.error?.message).toContain("--yes");

    await lore.run("folio attachment delete", ["A1", "--yes"]);
    expect(await lore.run("folio attachment list", [`F${folio}`])).toContain(
      "This folio has no attachments.",
    );
  });

  it("pulls a folio's attachment by name or shortId, and a quest's, back to disk (#Q4513)", async () => {
    const { lore } = await ownProject("Pull");
    const quest = await newQuest(lore);
    const folio = await newFolio(lore);
    await lore.fs.writeFile("/work/mockup.html", "<html>the mockup</html>");
    await lore.fs.writeFile("/work/probe.json", '{"p75": 1234}');
    await lore.run("attachments push", ["mockup.html", "--folio", `${folio}`]);
    await lore.run("attachments push", ["probe.json", "--quest", `${quest}`]);

    await lore.run("attachments pull", [
      "mockup.html",
      "--folio",
      `${folio}`,
      "--out",
      "pulled/",
    ]);
    expect(await lore.fs.readTextFile("/work/pulled/mockup.html")).toBe(
      "<html>the mockup</html>",
    );

    const [listed] =
      JSON.parse(
        await lore.run("folio attachment list", [
          `F${folio}`,
          "--output",
          "json",
        ]),
      ).attachments ?? [];
    await lore.run("attachments pull", [
      String(listed?.shortId ?? 1),
      "--folio",
      `${folio}`,
      "--out",
      "by-id.html",
    ]);
    expect(await lore.fs.readTextFile("/work/by-id.html")).toBe(
      "<html>the mockup</html>",
    );

    await lore.run("attachments pull", [
      "probe.json",
      "--quest",
      `${quest}`,
      "--out",
      "evidence/",
    ]);
    expect(await lore.fs.readTextFile("/work/evidence/probe.json")).toBe(
      '{"p75": 1234}',
    );

    const refused = await lore.fail("attachments pull", [
      "nope.png",
      "--folio",
      `${folio}`,
    ]);
    expect(refused.error?.message).toContain("mockup.html");
  });

  it("creates a quest behind a predecessor", async () => {
    const { lore } = await ownProject("Predecessor");
    const first = await newQuest(lore, "Goes first");

    const second = JSON.parse(
      await lore.run("quest create", [
        "--title",
        "Goes after",
        "--area",
        "core",
        "--priority",
        "low",
        "--depends-on",
        `Q${first}`,
        "--output",
        "json",
      ]),
    );

    const refused = await lore.fail("quest accept", [`Q${second.shortId}`]);
    expect(refused.error).toBeDefined();
  });

  it("creates, renames, nests, moves and deletes a directory", async () => {
    const { lore } = await ownProject("Directories");

    const parent = JSON.parse(
      await lore.run("directory create", ["Parent", "--output", "json"]),
    );
    const child = JSON.parse(
      await lore.run("directory create", [
        "Child",
        "--parent",
        `D${parent.shortId}`,
        "--output",
        "json",
      ]),
    );

    await lore.run("directory rename", [
      `${child.shortId}`,
      "--name",
      "Renamed",
    ]);
    expect(
      await lore.run("directory list", ["--directory", `${parent.shortId}`]),
    ).toContain(`D${child.shortId}  Renamed`);

    await lore.run("directory move", [`${child.shortId}`]);
    expect(await lore.run("directory list", [])).toContain(
      `D${child.shortId}  Renamed`,
    );

    const refused = await lore.fail("directory delete", [`${parent.shortId}`]);
    expect(refused.error?.message).toContain("--yes");

    await lore.run("directory delete", [`${parent.shortId}`, "--yes"]);
    expect(await lore.run("directory list", [])).not.toContain("Parent");
  });

  it("orients in a project, and reads what moved since a stamp", async () => {
    const { lore } = await ownProject("Orientation");
    const before = new Date(Date.now() - 60_000).toISOString();
    await newQuest(lore, "Moved");
    await newFolio(lore, "The rules");
    await lore.run("epic create", ["--title", "The plan"]);
    await lore.run("folio update", ["F1", "--pinned"]);

    const context = await lore.run("project context", []);
    expect(context).toContain("core");
    expect(context).toContain("The plan");
    expect(context).toContain("F1  The rules");
    expect(context).toContain("Pinned: F1 The rules");
    expect(context).toContain("Alpha body");

    const json = JSON.parse(
      await lore.run("project context", ["--output", "json"]),
    );
    expect(json.epics).toHaveLength(1);
    expect(json.folios).toHaveLength(1);

    const activity = await lore.run("project activity", ["--since", before]);
    expect(activity).toContain("create quest");
    expect(activity).toContain("Next: --since");

    const stamp = new Date(Date.now() + 60_000).toISOString();
    expect(await lore.run("project activity", ["--since", stamp])).toContain(
      "Nothing since then.",
    );
  });
});
