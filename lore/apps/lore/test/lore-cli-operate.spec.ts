import { AlephaLoreCli } from "@alepha/lore/cli";
import { ProjectController } from "@lore/core/api";
import { createTestMemberByProjectId } from "@lore/core/testing";
import {
  EpicController,
  FeedbackCommentController,
  FeedbackController,
  QuestController,
} from "@lore/plan/api";
import { artifacts, deployments, projectErrors } from "@lore/ship/schemas";
import { Alepha, AlephaError, z } from "alepha";
import { ApiKeyController } from "alepha/api/keys";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import {
  CliProvider,
  type CommandError,
  ConsoleOutputProvider,
  MemoryOutputProvider,
} from "alepha/command";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer, ServerProvider } from "alepha/server";
import { FileSystemProvider, MemoryFileSystemProvider } from "alepha/system";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";

/**
 * The commands that closed `GAPS` in `mcp-cli-parity.spec.ts`, against the real
 * Lore app, over HTTP, with a real API key: feedback, errors, insights,
 * releases, deployed copies, sigils, artifacts, deploys, stacks, automations
 * and a project merge.
 *
 * The parity spec proves a command exists. This one proves it reaches its
 * action: `$client` resolves by name at run time, so a command calling an
 * action the key cannot see compiles, and fails only here.
 */
const userDataSchema = z.object({
  username: z.string(),
  email: z.email(),
});

const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };

class Rows {
  projectErrors = $repository(projectErrors);
  artifacts = $repository(artifacts);
  deployments = $repository(deployments);
}

interface TestContext {
  alepha: Alepha;
  hostname: string;
}

type TestUser = { id: string; roles: string[] };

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
  alepha.inject(Rows);

  await alepha.start();

  return {
    alepha,
    hostname: alepha.inject(ServerProvider).hostname,
  };
};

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

  const run = async (path: string, argv: string[] = []): Promise<string> => {
    out.clear();
    await cli.inject(CliProvider).run(command(path), { argv, root: "/work" });
    return out.text;
  };

  const json = async (path: string, argv: string[] = []) =>
    JSON.parse(await run(path, [...argv, "--output", "json"]));

  const fail = async (path: string, argv: string[] = []) => {
    out.clear();
    const error = await cli
      .inject(CliProvider)
      .run(command(path), { argv, root: "/work" })
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    return error as CommandError | undefined;
  };

  return { cli, run, json, fail, fs, text: () => out.text };
};

describe("the rest of MCP, from the lore CLI, against Lore", () => {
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

  const createUser = async (): Promise<TestUser> => {
    const fake = ctx.alepha.inject(FakeProvider).generate(userDataSchema);
    const response = await ctx.alepha
      .inject(AdminUserController)
      .createUser.fetch(
        { body: { ...fake, roles: ["user"] } },
        { user: adminUser },
      );
    return { id: response.data.id, roles: response.data.roles };
  };

  const ownProject = async (title = "Lore CLI ops", owner?: TestUser) => {
    const user = owner ?? (await createUser());
    const project = await ctx.alepha
      .inject(ProjectController)
      .createProject.fetch(
        {
          body: {
            title,
            capabilities: [
              {
                key: "plan",
                options: { epics: true, releases: true, feedback: true },
              },
              { key: "remember" },
              { key: "ship", options: { track: true, deploy: true } },
              // Prompts runs every agent, the triage included (#E175).
              { key: "prompts" },
            ],
          },
        },
        { user },
      );
    const key = await ctx.alepha
      .inject(ApiKeyController)
      .createApiKey.fetch({ body: { name: `lore cli ${title}` } }, { user });
    const lore = cliFor(ctx, key.data.token, project.data.slug);
    clis.push(lore.cli);
    return { owner: user, project: project.data, lore };
  };

  it("lists a comment's files on feedback get, and reads one with attachment get", async () => {
    const { owner, project, lore } = await ownProject();
    const feedbackApi = ctx.alepha.inject(FeedbackController);
    const submitted = await feedbackApi.submitFeedback.fetch(
      {
        params: { projectId: project.id },
        body: { title: "Broken export", description: "See the log" },
      },
      { user: owner },
    );
    // In process: over HTTP, Bun's `fetch` adds a charset to the file's type,
    // which the list of allowed types does not know.
    const upload = await feedbackApi.uploadFeedbackAttachment.run(
      {
        params: { projectId: project.id },
        body: {
          file: new File(["export failed at row 12"], "export.txt", {
            type: "text/plain",
          }),
        },
      },
      { user: owner },
    );
    await ctx.alepha
      .inject(FeedbackCommentController)
      .createFeedbackComment.fetch(
        {
          params: { id: submitted.data.id },
          body: { body: "The log", attachments: [upload.id] },
        },
        { user: owner },
      );
    const { items } = await lore.json("feedback list");
    const ref = `P${items[0].shortId}`;

    expect(await lore.run("feedback get", [ref])).toContain(
      `${upload.id}  export.txt`,
    );
    expect(
      await lore.run("feedback attachment get", [
        ref,
        "--attachment",
        upload.id,
      ]),
    ).toContain("export failed at row 12");
  });

  it("manages prompts with lore prompt: create, render, trigger, pin, duplicate, delete (#Q4282)", async () => {
    const { owner, project, lore } = await ownProject();
    const { data: quest } = await ctx.alepha
      .inject(QuestController)
      .createQuest.fetch(
        {
          body: {
            projectId: project.id,
            title: "Fix the cart",
            description: "The cart forgets",
            area: "general",
            priority: "low",
          } as never,
        },
        { user: owner },
      );
    await lore.run("prompt create", [
      "cart-check",
      "--text",
      "Check {{quest.reference}} {{quest.title}} in {{project}}.",
      "--arg",
      "quest:quest:todo|in_progress",
      "--source",
      "read",
    ]);
    const listed = await lore.run("prompt list");
    expect(listed).toContain("cart-check");
    expect(listed).toContain("work-quest");

    const text = await lore.run("prompt render", [
      "cart-check",
      "--quest",
      `Q${quest.shortId}`,
    ]);
    expect(text).toContain(`#Q${quest.shortId} Fix the cart`);

    expect(
      await lore.run("prompt trigger", [
        "cart-check",
        "--on",
        "event:quest.created",
      ]),
    ).toContain("cart-check runs event:quest.created");
    await lore.run("prompt pin", ["cart-check", "--on", "quest,quests"]);
    const pinned = await lore.json("prompt get", ["cart-check"]);
    expect(pinned).toMatchObject({
      source: "read",
      on: "event:quest.created",
      pins: ["quest", "quests"],
      args: [
        { name: "quest", type: "quest", accepts: ["todo", "in_progress"] },
      ],
    });
    await lore.run("prompt unpin", ["cart-check", "--on", "quests"]);
    expect((await lore.json("prompt get", ["cart-check"])).pins).toEqual([
      "quest",
    ]);
    await lore.run("prompt disable", ["cart-check"]);
    expect((await lore.json("prompt get", ["cart-check"])).enabled).toBe(false);

    // A built-in's source is set on it, its words stay frozen.
    await lore.run("prompt update", ["security-check", "--source", "none"]);
    expect((await lore.json("prompt get", ["security-check"])).source).toBe(
      "none",
    );
    const frozen = await lore.fail("prompt update", [
      "security-check",
      "--text",
      "Other words",
    ]);
    expect(frozen?.message).toContain("is a built-in prompt");

    await lore.run("prompt duplicate", [
      "security-check",
      "--new-name",
      "my-check",
    ]);
    await lore.run("prompt delete", ["my-check"]);
    expect(await lore.run("prompt list")).not.toContain("my-check");
    expect(await lore.run("job freeze")).toContain(
      "Jobs frozen, 0 waiting jobs cancelled",
    );
    expect(await lore.run("job list")).toContain("Jobs frozen since");
    expect(await lore.run("job unfreeze")).toContain("Jobs unfrozen");
  });

  it("links a prompt's rules folio with lore prompt update --rules, shows it and renders it (#Q6671)", async () => {
    const { lore } = await ownProject();
    const { shortId } = await lore.json("folio create", [
      "--title",
      "Update rules",
      "--summary",
      "What an update may touch.",
      "--content=- Never update the database driver.",
    ]);
    const folio = `#F${shortId}`;

    await lore.run("prompt update", ["security-check", "--rules", folio]);
    expect((await lore.json("prompt get", ["security-check"])).rules).toEqual({
      number: shortId,
      title: "Update rules",
      text: "- Never update the database driver.",
    });
    const shown = await lore.run("prompt get", ["security-check"]);
    expect(shown).toMatch(new RegExp(`Rules:? +${folio} Update rules`));
    expect(shown.indexOf("## Project rules")).toBeGreaterThan(-1);
    expect(shown.indexOf("## Project rules")).toBeLessThan(
      shown.indexOf("- Never update the database driver."),
    );
    expect(await lore.run("prompt render", ["security-check"])).toContain(
      "<project-rules>\n- Never update the database driver.\n</project-rules>",
    );

    const refused = await lore.fail("prompt update", [
      "security-check",
      "--rules",
      "F999",
    ]);
    expect(refused?.message).toContain("No folio #F999");

    // Deleted under the link: get says why, and shows no rules.
    await lore.run("folio delete", [folio, "--yes"]);
    const broken = await lore.run("prompt get", ["security-check"]);
    expect(broken).toContain("is deleted");
    expect(broken).not.toContain("## Project rules");

    await lore.run("prompt update", ["security-check", "--rules", ""]);
    expect(
      (await lore.json("prompt get", ["security-check"])).rules,
    ).toBeUndefined();
  });

  it("triages feedback: reads it, answers it, accepts one and rejects one", async () => {
    const { owner, project, lore } = await ownProject();
    const submit = (title: string) =>
      ctx.alepha.inject(FeedbackController).submitFeedback.fetch(
        {
          params: { projectId: project.id },
          body: { title, description: "It broke on my phone" },
        },
        { user: owner },
      );
    await submit("Wontfix request");
    await submit("Broken header");
    const { items } = await lore.json("feedback list");
    const first = items.find((it: any) => it.title === "Broken header");
    const second = items.find((it: any) => it.title === "Wontfix request");
    const ref = `P${first.shortId}`;

    expect(await lore.run("feedback list")).toContain(ref);

    await lore.run("feedback comment add", [
      ref,
      "--body",
      "Reproduced on Safari",
      "--as",
      "claude-code",
    ]);
    const read = await lore.json("feedback get", [ref]);
    expect(read.title).toBe("Broken header");
    expect(read.comments[0].source).toEqual({
      kind: "cli",
      client: "claude-code",
    });
    expect(await lore.run("feedback get", [ref])).toContain(
      "Reproduced on Safari",
    );

    // Working it with an agent needs an Agent host: the refusal says which
    // (#Q4282, `lore prompt run` in place of `lore feedback triage`).
    const noHost = await lore.fail("prompt run", [
      "work-feedback",
      "--feedback",
      ref,
    ]);
    expect(noHost?.message).toContain("has no Agent host");

    await lore.run("feedback accept", [ref]);
    await lore.run("feedback reject", [`P${second.shortId}`]);
    expect(await lore.run("feedback list")).toContain("No feedback here.");
    expect(await lore.run("feedback list", ["--status", "accepted"])).toContain(
      ref,
    );

    const quest = await lore.json("quest create", [
      "--title",
      "Fix the header",
      "--area",
      "core",
      "--priority",
      "low",
      "--feedback",
      ref,
      "--due-at",
      "2030-01-02T03:04:05.000Z",
    ]);
    expect(quest.feedbackId).toBe(first.id);
    expect(quest.dueAt).toContain("2030-01-02");
  });

  it("triages errors, and reads insights", async () => {
    const { project, lore } = await ownProject();
    const rows = ctx.alepha.inject(Rows);
    const now = new Date().toISOString();
    const seed = (fingerprint: string) =>
      rows.projectErrors.create({
        projectId: project.id,
        fingerprint,
        name: "TypeError",
        message: `boom ${fingerprint}`,
        firstSeenAt: now,
        lastSeenAt: now,
        count: 3,
        status: "open",
      });
    const resolved = await seed("one");
    const forwarded = await seed("two");

    const inbox = await lore.run("error list");
    expect(inbox).toContain(`B${resolved.id}`);
    expect(inbox).toContain("boom two");

    await lore.run("error resolve", [`B${resolved.id}`]);
    expect(await lore.run("error list")).not.toContain(`B${resolved.id}`);
    expect(await lore.run("error list", ["--include-resolved"])).toContain(
      `B${resolved.id}`,
    );

    await lore.run("error reopen", [`B${resolved.id}`]);
    expect(await lore.run("error list")).toContain(`B${resolved.id}`);

    const { questShortId } = await lore.json("error forward", [
      `B${forwarded.id}`,
    ]);
    expect(await lore.run("quest get", [`Q${questShortId}`])).toContain(
      "boom two",
    );

    const insights = await lore.json("insights read", ["--range", "1d"]);
    expect(insights.range).toBe("1d");
    expect(await lore.run("insights read", ["--segment", "errors"])).toContain(
      "Errors:",
    );
  });

  it("walks a release from create to delete", async () => {
    const { owner, project, lore } = await ownProject();
    const epic = await ctx.alepha
      .inject(EpicController)
      .createEpic.fetch(
        { params: { projectId: project.id }, body: { title: "An epic" } },
        { user: owner },
      );

    await lore.run("releases create", ["--tag", "1.0.0", "--title", "One"]);
    await lore.run("releases create", ["--tag", "1.1.0"]);
    expect(await lore.run("releases list")).toContain("1.1.0");

    await lore.run("releases update", ["--tag", "1.1.0", "--title", "Next"]);
    expect((await lore.json("releases get", ["--tag", "1.1.0"])).title).toBe(
      "Next",
    );

    await lore.run("releases attach", [
      "--tag",
      "1.0.0",
      "--epic",
      `E${epic.data.number}`,
    ]);
    expect(await lore.run("releases get", ["--tag", "1.0.0"])).toContain(
      "An epic",
    );
    await lore.run("releases detach", [
      "--tag",
      "1.0.0",
      "--epic",
      `E${epic.data.number}`,
    ]);
    expect(await lore.run("releases get", ["--tag", "1.0.0"])).not.toContain(
      "An epic",
    );

    const quest = await lore.json("quest create", [
      "--title",
      "Ships in one",
      "--area",
      "core",
      "--priority",
      "low",
      "--release",
      "1.0.0",
    ]);
    expect(
      (await lore.json("releases get", ["--tag", "1.0.0"])).looseQuests,
    ).toHaveLength(1);
    await lore.run("quest update", [`Q${quest.shortId}`, "--release", ""]);
    expect(
      (await lore.json("releases get", ["--tag", "1.0.0"])).looseQuests,
    ).toHaveLength(0);

    await lore.run("releases set default", ["--tag", "1.1.0"]);
    expect(await lore.run("releases list")).toContain("open, default");
    await lore.run("releases set default", ["--clear"]);
    expect(await lore.run("releases list")).not.toContain("open, default");
    const neither = await lore.fail("releases set default");
    expect(neither?.message).toContain("--clear");

    await lore.run("releases publish", [
      "--tag",
      "1.0.0",
      "--title",
      "Shipped",
    ]);
    expect(await lore.run("releases list")).toContain("released");
    expect(
      await lore.run("releases changelog", ["--tag", "1.0.0", "--frozen"]),
    ).toContain("#");
    const refused = await lore.fail("releases changelog", ["--tag", "1.0.0"]);
    expect(refused?.message).toContain("already published");

    const unconfirmed = await lore.fail("releases delete", ["--tag", "1.1.0"]);
    expect(unconfirmed?.message).toContain("--yes");
    await lore.run("releases delete", ["--tag", "1.1.0", "--yes"]);
    expect(await lore.run("releases list")).not.toContain("1.1.0");
  });

  it("tracks a deployed copy, mints its sigil, and reads what it deployed", async () => {
    const { lore } = await ownProject();
    const pair = ["--app", "acme", "--env", "staging"];

    await lore.run("apps instance create", pair);
    expect(await lore.run("apps instance list")).toContain("acme/staging");
    await lore.run("apps instance update", [
      ...pair,
      "--url",
      "https://acme.example.com",
    ]);
    expect((await lore.json("apps instance get", pair)).url).toBe(
      "https://acme.example.com",
    );
    const nothing = await lore.fail("apps instance update", pair);
    expect(nothing?.message).toContain("Nothing to update");

    const minted = await lore.json("sigil create", pair);
    expect(minted.token).toMatch(/^sg_/);
    const [sigil] = await lore.json("sigil list");
    expect(sigil.name).toBe("acme/staging");
    const rotated = await lore.json("sigil rotate", [sigil.id]);
    expect(rotated.token).not.toBe(minted.token);

    const unconfirmed = await lore.fail("sigil delete", [sigil.id]);
    expect(unconfirmed?.message).toContain("--yes");
    await lore.run("sigil delete", [sigil.id, "--yes"]);
    expect(await lore.run("sigil list")).toContain("no sigils");

    expect(await lore.run("artifacts list")).toContain("No artifacts.");
    const noBuild = await lore.fail("artifacts get", [
      "--app",
      "acme",
      "--tag",
      "1.0.0",
    ]);
    expect(noBuild?.message).toContain("No artifact tagged");

    const noRun = await lore.fail("deploy status", pair);
    expect(noRun?.message).toContain("never been deployed");
    const noTarget = await lore.fail("deploy status");
    expect(noTarget?.message).toContain("--deployment");

    const noStack = await lore.fail("stack get", ["--name", "nothing"]);
    expect(noStack?.message).toContain("nothing");

    const keep = await lore.fail("apps instance delete", pair);
    expect(keep?.message).toContain("--yes");
    await lore.run("apps instance delete", [...pair, "--yes"]);
    expect(await lore.run("apps instance list")).not.toContain("acme/staging");
  });

  it("records a deploy that happened outside Lore, on the commit it names (#Q6509)", async () => {
    const { project, lore } = await ownProject();
    const commit = "0b35cb37".repeat(5);
    const pair = ["--app", "acme", "--env", "production"];
    await lore.run("apps instance create", pair);
    await ctx.alepha.inject(Rows).artifacts.create({
      projectId: project.id,
      app: "acme",
      tag: "latest",
      runtime: "node",
      format: "archive",
      sha256: "a".repeat(64),
      commitSha: commit,
    });

    const other = await lore.fail("deploy record", [
      ...pair,
      "--commit",
      "f".repeat(40),
    ]);
    expect(other?.message).toContain("was built from 0b35cb370b35");
    expect((await lore.fail("deploy status", pair))?.message).toContain(
      "never been deployed",
    );

    await lore.run("deploy record", [...pair, "--commit", commit]);
    const run = await lore.json("deploy status", pair);
    expect(run).toMatchObject({ status: "succeeded", commitSha: commit });
  });

  it("deletes a build only once its app@tag is typed, after saying what goes (#Q6452)", async () => {
    const { project, lore } = await ownProject();
    const rows = ctx.alepha.inject(Rows);
    const build = (tag: string, runtime: string, digit: string) =>
      rows.artifacts.create({
        projectId: project.id,
        app: "acme",
        tag,
        runtime,
        format: "image",
        reference: `ghcr.io/acme/web:${tag}`,
        sha256: digit.repeat(64),
        ...(runtime === "node" ? { size: 2048, commitSha: "0b35cb375" } : {}),
      });
    const left = async () =>
      (await rows.artifacts.findMany({}))
        .map((row) => `${row.tag} ${row.runtime}`)
        .sort();
    const node = await build("1.2.3", "node", "a");
    await build("1.2.3", "bun", "b");
    await build("latest", "node", "c");
    const copy = await lore.json("apps instance create", [
      "--app",
      "acme",
      "--env",
      "staging",
    ]);
    await rows.deployments.create({
      projectId: project.id,
      instanceId: copy.id,
      app: "acme",
      tag: "1.2.3",
      sha256: node.sha256,
      status: "succeeded",
      log: [],
    });
    const all = ["1.2.3 bun", "1.2.3 node", "latest node"];

    // No confirmation, or a wrong one: what goes is printed, nothing does.
    const missing = await lore.fail("artifacts delete", ["acme", "1.2.3"]);
    expect(missing?.message).toContain("--confirm acme@1.2.3");
    const printed = lore.text();
    expect(printed).toContain("these 2 builds");
    expect(printed).toContain("node image  2048 bytes  commit 0b35cb375");
    expect(printed).toContain("bun image  size unknown  no commit");
    expect(printed).toContain("Warning: this tag is running on acme/staging");
    const wrong = await lore.fail("artifacts delete", [
      "acme",
      "1.2.3",
      "--confirm",
      "acme@1.2.4",
    ]);
    expect(wrong?.message).toContain("nothing was deleted");
    expect(await left()).toEqual(all);

    await lore.fail("artifacts delete", ["acme", "latest"]);
    expect(lore.text()).toContain("Warning: deploys that name no tag");

    const none = await lore.fail("artifacts delete", [
      "acme",
      "1.2.3",
      "--format",
      "archive",
      "--confirm",
      "acme@1.2.3",
    ]);
    expect(none?.message).toContain("It has: bun image, node image");

    // A rank that reads and pushes, and may not delete.
    const member = await createUser();
    await createTestMemberByProjectId(ctx.alepha, project.id, member.id, {
      rank: "member",
    });
    const key = await ctx.alepha
      .inject(ApiKeyController)
      .createApiKey.fetch({ body: { name: "member" } }, { user: member });
    const theirs = cliFor(ctx, key.data.token, project.slug);
    clis.push(theirs.cli);
    const confirmed = ["acme", "1.2.3", "--confirm", "acme@1.2.3"];
    const denied = await theirs.fail("artifacts delete", confirmed);
    expect(denied?.message).toContain("artifact:delete");
    expect(await left()).toEqual(all);

    // One variant, which the copy does not run, then the rest of the tag.
    const one = await lore.json("artifacts delete", [
      ...confirmed,
      "--runtime",
      "bun",
    ]);
    expect(one).toMatchObject({ ok: true, app: "acme", tag: "1.2.3" });
    expect(one.deleted).toHaveLength(1);
    expect(one.warnings).toEqual([]);
    expect(await left()).toEqual(["1.2.3 node", "latest node"]);
    expect(await lore.run("artifacts delete", confirmed)).toContain(
      "Deleted acme@1.2.3.",
    );
    expect(await left()).toEqual(["latest node"]);
  });

  it("plans a project merge by default, and applies it only when told to", async () => {
    const { owner, project, lore } = await ownProject("Merge source");
    const target = await ownProject("Merge target", owner);
    const quest = await lore.json("quest create", [
      "--title",
      "Moves",
      "--area",
      "core",
      "--priority",
      "low",
    ]);

    const argv = ["--source", project.slug, "--target", target.project.slug];
    const plan = await lore.run("project merge", argv);
    expect(plan).toContain("Nothing was written");
    expect(await lore.run("quest get", [`Q${quest.shortId}`])).toContain(
      "Moves",
    );

    await lore.run("project merge", [...argv, "--no-dry-run"]);
    expect(await target.lore.run("quest list")).toContain("Moves");
  });

  it("updates what only the tool used to reach on a quest", async () => {
    const { lore } = await ownProject();
    const draft = await lore.json("epic create", ["--title", "A draft epic"]);
    const quest = await lore.json("quest create", [
      "--title",
      "A quest",
      "--area",
      "core",
      "--priority",
      "low",
      "--objective",
      "First",
      "--epic",
      `E${draft.number}`,
    ]);
    const ref = `Q${quest.shortId}`;

    expect(await lore.run("quest list")).not.toContain(ref);
    expect(await lore.run("quest list", ["--status", "draft"])).toContain(ref);
    expect(
      await lore.run("quest list", [
        "--status",
        "draft",
        "--search",
        "nothing",
      ]),
    ).not.toContain(ref);

    const read = await lore.json("quest get", [ref]);
    // Over 255 characters on purpose: the flag once kept the default text
    // cap and refused any list longer than two or three items (#Q3578).
    const added = [1, 2, 3].map((n) => ({
      title: `Added objective ${n}, worded at the length a real objective takes`,
      completed: false,
    }));
    const updated = await lore.json("quest update", [
      ref,
      "--due-at",
      "2030-01-02T03:04:05.000Z",
      "--objectives",
      JSON.stringify([{ ...read.objectives[0], title: "Reworded" }, ...added]),
    ]);
    expect(updated.dueAt).toContain("2030-01-02");
    expect(updated.objectives.map((o: { title: string }) => o.title)).toEqual([
      "Reworded",
      ...added.map((o) => o.title),
    ]);

    const cleared = await lore.json("quest update", [ref, "--due-at", ""]);
    expect(cleared.dueAt).toBeUndefined();

    const stale = await lore.fail("quest update", [
      ref,
      "--title",
      "Overwrites",
      "--expected-updated-at",
      read.updatedAt,
    ]);
    expect(stale?.message).toBeDefined();
    expect((await lore.json("quest get", [ref])).title).toBe("A quest");

    const noList = await lore.fail("quest update", [ref, "--objectives", "{}"]);
    expect(noList?.message).toContain("JSON array");

    await lore.run("folio create", [
      "--title",
      "Pinned note",
      "--summary",
      "A note everyone reads",
      "--content",
      "Hello",
      "--pinned",
    ]);
    expect(await lore.json("folio list")).toMatchObject([{ pinned: true }]);
  });
});
