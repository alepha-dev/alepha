import {
  LorePermissions,
  ProjectMergeService,
  PromptRegistry,
} from "@lore/core/api";
import type { PromptArg } from "@lore/core/schemas";
import { createTestMember, createTestProject } from "@lore/core/testing";
import { releases } from "@lore/plan/schemas";
import { createTestEpic, createTestQuest } from "@lore/plan/testing";
import { PromptController, ShadowedPrompts } from "@lore/prompts/api";
import { prompts } from "@lore/prompts/schemas";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";
import { TestEntityRepositories } from "./fixtures/entities.ts";

class PromptRows {
  rows = $repository(prompts);
  releases = $repository(releases);
}

/**
 * Prompts (#E174, #Q4274): the built-ins of the server's registry merged
 * with a project's rows, custom prompts, duplicate, render with typed args
 * and the statuses each arg accepts, the merge, and `prompt:manage`.
 */
describe("prompts", () => {
  let alepha: Alepha;
  let controller: PromptController;
  let rows: PromptRows["rows"];
  let registry: PromptRegistry;
  let merge: ProjectMergeService;
  let entities: TestEntityRepositories;
  let owner: UserAccountToken;
  let project: Awaited<ReturnType<typeof createTestProject>>;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    bootLore(alepha);
    controller = alepha.inject(PromptController);
    rows = alepha.inject(PromptRows).rows;
    registry = alepha.inject(PromptRegistry);
    merge = alepha.inject(ProjectMergeService);
    entities = alepha.inject(TestEntityRepositories);
    await alepha.start();
    project = await createTestProject(alepha, { title: "Acme" });
    owner = { id: project.createdBy!, roles: ["user"] };
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const list = async (projectId = project.id) =>
    (
      await controller.listPrompts.run(
        { params: { projectId } },
        { user: owner },
      )
    ).items;
  const render = (name: string, args: Record<string, string>, user = owner) =>
    controller.renderPrompt.run(
      { params: { projectId: project.id, name }, body: { args } },
      { user },
    );

  it("answers every prompt's lightweight metadata without full text (#Q4817, #Q4964)", async ({
    expect,
  }) => {
    const whole = await list();
    const titles = await controller.listPromptTitles.run(
      { params: { projectId: project.id } },
      { user: owner },
    );
    expect(titles.items).toEqual(
      whole.map(
        ({
          name,
          title,
          args,
          pins,
          pinStatuses,
          permission,
          host,
          agent,
          agentAccount,
        }) => ({
          name,
          title,
          args,
          pins,
          ...(pinStatuses ? { pinStatuses } : {}),
          permission,
          ...(host ? { host } : {}),
          ...(agent ? { agent } : {}),
          ...(agentAccount ? { agentAccount } : {}),
        }),
      ),
    );
    for (const item of titles.items) {
      expect("text" in item).toBe(false);
      expect("description" in item).toBe(false);
    }
  });

  it("pins a prompt to the registered pages only: a built-in's row created, an unknown page refused (#Q4284)", async ({
    expect,
  }) => {
    const answer = await controller.listPrompts.run(
      { params: { projectId: project.id } },
      { user: owner },
    );
    expect(answer.pages.map((it) => it.key)).toEqual([
      "quests",
      "quest",
      "epics",
      "epic",
      "feedback",
      "feedback-item",
      "releases",
      "release",
      "errors",
      "error",
    ]);
    // Requirements' views exist only with Plan's `requirements` on (#Q4412).
    expect(registry.pages().map((it) => it.key)).toContain("use-case");
    // The Code page's Dependencies tab, only with Build on (#Q6635).
    const coded = await createTestProject(alepha, {
      capabilities: [{ key: "build" }, { key: "prompts" }],
    });
    await createTestMember(alepha, coded, owner.id);
    expect(
      (
        await controller.listPrompts.run(
          { params: { projectId: coded.id } },
          { user: owner },
        )
      ).pages.map((it) => it.key),
    ).toContain("dependencies");
    expect(answer.pages.find((it) => it.key === "quest")?.gives).toBe("quest");
    const pinned = await controller.updatePrompt.run(
      {
        params: { projectId: project.id, name: "work-quest" },
        body: { pins: ["quest", "quests", "quest"] },
      },
      { user: owner },
    );
    expect(pinned.pins).toEqual(["quest", "quests"]);
    const row = await rows.getOne({
      where: { projectId: { eq: project.id }, name: { eq: "work-quest" } },
    });
    expect(row).toMatchObject({ builtin: true, pins: ["quest", "quests"] });
    expect((await list()).find((it) => it.name === "work-quest")?.pins).toEqual(
      ["quest", "quests"],
    );

    await expect(
      controller.updatePrompt.run(
        {
          params: { projectId: project.id, name: "work-quest" },
          body: { pins: ["dashboard"] },
        },
        { user: owner },
      ),
    ).rejects.toThrow("No page 'dashboard' to pin a prompt to");
  });

  it("pins each built-in to its pages until the project sets its own, and keeps an unpin from every page (#Q4339)", async ({
    expect,
  }) => {
    const answer = await controller.listPrompts.run(
      { params: { projectId: project.id } },
      { user: owner },
    );
    const pinsOf = (items: typeof answer.items) =>
      Object.fromEntries(items.map((it) => [it.name, it.pins]));
    expect(pinsOf(answer.items)).toMatchObject({
      "review-epic": ["epic"],
      "work-epic": ["epic"],
      land: ["epic"],
      "work-quest": ["quest"],
      "work-feedback": ["feedback-item"],
      triage: ["feedback"],
      "work-loose-quests": ["quests"],
      "weekly-status": [],
      "security-check": [],
      "dependency-update": ["dependencies"],
      "vendor-sync": ["dependencies"],
    });
    const titles = await controller.listPromptTitles.run(
      { params: { projectId: project.id } },
      { user: owner },
    );
    expect(
      titles.items.find((it) => it.name === "work-epic")?.pinStatuses,
    ).toEqual({ epic: ["ready", "in_progress"] });
    expect(titles.items.find((it) => it.name === "land")?.pinStatuses).toEqual({
      epic: ["landing"],
    });
    // Each default is a registered page, and a view's item fills the arg
    // or scopes the pin by status (#Q5401).
    // The registry's pages, not the project's: Requirements' views are left
    // out of a project with that option off (#Q4412).
    const pages = new Map(registry.pages().map((it) => [it.key, it]));
    for (const builtin of registry.all()) {
      for (const pin of builtin.pins ?? []) {
        const page = pages.get(pin);
        expect(page, `${builtin.name} on ${pin}`).toBeDefined();
        if (page?.gives) {
          const hasArg = builtin.args.some((it) => it.type === page.gives);
          const hasPinStatuses = (builtin.pinStatuses?.[pin]?.length ?? 0) > 0;
          expect(hasArg || hasPinStatuses, `${builtin.name} on ${pin}`).toBe(
            true,
          );
        } else {
          // A list gives no item: a prompt pinned to it takes no arg, or
          // only args no page gives, which its run dialog asks
          // (`import-specification` on the requirement list, #Q4752).
          const given = new Set(registry.pages().map((it) => it.gives));
          for (const arg of builtin.args) {
            expect(given.has(arg.type), `${builtin.name} ${arg.name}`).toBe(
              false,
            );
          }
        }
      }
    }

    // A row written for something else still takes the default pins.
    await controller.updatePrompt.run(
      {
        params: { projectId: project.id, name: "work-quest" },
        body: { enabled: false },
      },
      { user: owner },
    );
    expect((await list()).find((it) => it.name === "work-quest")?.pins).toEqual(
      ["quest"],
    );

    // Unpinned from every page: the stored [] wins, read after read.
    const unpinned = await controller.updatePrompt.run(
      {
        params: { projectId: project.id, name: "work-quest" },
        body: { pins: [] },
      },
      { user: owner },
    );
    expect(unpinned.pins).toEqual([]);
    expect((await list()).find((it) => it.name === "work-quest")?.pins).toEqual(
      [],
    );
    // A custom prompt starts pinned nowhere.
    await controller.createPrompt.run(
      {
        params: { projectId: project.id },
        body: { name: "nightly", text: "List the open quests." },
      },
      { user: owner },
    );
    expect((await list()).find((it) => it.name === "nightly")?.pins).toEqual(
      [],
    );
  });

  it("asks every build prompt for a look at a changed screen when playwright-cli is there, and to say so when not (#Q4346)", async ({
    expect,
  }) => {
    for (const name of [
      "work-quest",
      "work-epic",
      "work-loose-quests",
      "work-feedback",
    ]) {
      const text = registry.get(name)?.text ?? "";
      expect(text, name).toContain("## A look at what the user sees");
      expect(text, name).toContain("`command -v playwright-cli`");
      expect(text, name).toContain("no visual check was made");
      expect(text, name).toContain("You cannot attach a screenshot");
    }
    for (const name of ["review-epic", "security-check"]) {
      expect(registry.get(name)?.text, name).not.toContain("playwright-cli");
    }
  });

  it("names the browser step in dependency-update (#Q4429)", async ({
    expect,
  }) => {
    const update = registry.get("dependency-update")?.text ?? "";
    expect(update).toContain("`command -v playwright-cli`");
    expect(update).toContain("open its main screens");
  });

  it("asks triage to look at a screen a report describes, and keeps needs-human for what a person must decide (#Q4428)", async ({
    expect,
  }) => {
    const text = registry.get("triage")?.text ?? "";
    expect(text).toContain("`command -v playwright-cli`");
    expect(text).toContain("open the page at the viewport `context` names");
    expect(text).toContain("the report was not reproduced");
    expect(text).toContain(
      "only when a person must decide before anyone builds it",
    );
    expect(text).toContain("a new table or column, a new API surface");
    expect(text).not.toContain("a migration or money");
  });

  it("lists Plan's eleven built-ins and Ship's one with their args and accepted statuses, and leaves out one the project cannot use", async ({
    expect,
  }) => {
    const items = await list();
    expect(items.map((it) => it.name)).toEqual([
      "review-epic",
      "work-epic",
      "work-quest",
      "work-feedback",
      "triage",
      "work-loose-quests",
      "weekly-status",
      "security-check",
      "dependency-update",
      "vendor-sync",
      "land",
      "investigate-error",
    ]);
    const byName = Object.fromEntries(items.map((it) => [it.name, it]));
    expect(byName["review-epic"]!.args).toEqual([
      { name: "epic", type: "epic", accepts: ["draft", "ready"] },
    ]);
    expect(byName["work-quest"]).toMatchObject({
      builtin: true,
      source: "write",
      permission: "quest:update",
      timeoutSeconds: 14_400,
    });
    expect(byName["work-quest"]!.text).toContain("{{quest.reference}}");
    expect(byName["work-quest"]!.text).not.toContain("{{reference}}");
    expect(registry.get("review-pr")).toBeUndefined();
    expect(registry.get("fix-pr")).toBeUndefined();

    const narrow = await createTestProject(alepha, {
      capabilities: [
        { key: "plan", options: { epics: false, feedback: false } },
        { key: "prompts" },
      ],
    });
    await createTestMember(alepha, narrow, owner.id);
    const names = (await list(narrow.id)).map((it) => it.name);
    expect(names).not.toContain("review-epic");
    expect(names).not.toContain("triage");
    expect(names).toContain("work-quest");
    await expect(
      controller.renderPrompt.run(
        {
          params: { projectId: narrow.id, name: "triage" },
          body: { args: {} },
        },
        { user: owner },
      ),
    ).rejects.toThrow("needs a capability");
  });

  it("tells every work prompt to comment on a quest not fully done and tag it needs-answer when it asks (#Q4279)", async ({
    expect,
  }) => {
    const byName = Object.fromEntries(
      (await list()).map((it) => [it.name, it]),
    );
    for (const name of [
      "work-quest",
      "work-epic",
      "work-loose-quests",
      "work-feedback",
    ]) {
      expect(byName[name]!.text).toContain("## A quest not fully done");
      expect(byName[name]!.text).toContain("`needs-answer`");
    }
    expect(byName["work-loose-quests"]!.text).toContain(
      "not tagged `needs-human`",
    );
    expect(byName["work-epic"]!.text).toContain("whatever its tags");
    expect(byName.triage!.text).not.toContain("Build automation");
    expect(byName.triage!.text).toContain("It is not `needs-answer`");
  });

  it("hands a quest left on a question back to todo, and has a run of loose quests reread the needs-answer ones (#Q4347)", async ({
    expect,
  }) => {
    const byName = Object.fromEntries(
      (await list()).map((it) => [it.name, it]),
    );
    for (const name of [
      "work-quest",
      "work-epic",
      "work-loose-quests",
      "work-feedback",
    ]) {
      const text = byName[name]!.text;
      // The shared rule, then each prompt's own stop rule.
      expect(text).toContain(
        "hand it back with `quest_unassign` once the comment and the tag are written, so it reads `todo` again",
      );
      expect(text).not.toContain("unless you stop on");
      expect(text).not.toContain("still open, unless");
    }
    const loose = byName["work-loose-quests"]!.text;
    // A tagged quest is no longer skipped on its tag alone.
    expect(loose).not.toContain(
      "or tagged `needs-answer`, stays in `todo` and does not count",
    );
    expect(loose).toContain(
      "A quest tagged `needs-answer` is never skipped on its tag alone",
    );
    // One an earlier run left accepted is found too.
    expect(loose).toContain('status "in_progress" and that tag');
  });

  it("never takes a quest assigned to somebody else, names what it left, and hands back with keepAssignee (#Q4822)", async ({
    expect,
  }) => {
    const byName = Object.fromEntries(
      (await list()).map((it) => [it.name, it]),
    );
    for (const name of ["work-quest", "work-epic", "work-loose-quests"]) {
      const text = byName[name]!.text;
      expect(text).toContain("assigned to somebody else");
      expect(text).toMatch(/never `quest_assign` it to yourself/i);
      // The shared rule: a quest handed to the run stays its assignee's.
      expect(text).toContain("`quest_unassign` and `keepAssignee: true`");
    }
    const loose = byName["work-loose-quests"]!.text;
    expect(loose).toContain('`assignee: "me"`');
    expect(loose).toContain("**Left to their owners**");
    const epic = byName["work-epic"]!.text;
    expect(epic).toContain("except a quest assigned to somebody else");
    expect(epic).toContain("**Left to their owners**");
    expect(byName["work-quest"]!.text).toContain("stop here and say so");

    expect(byName["triage"]!.text).toContain("assigned, not started");
    const weekly = byName["weekly-status"]!.text;
    expect(weekly).toContain("**Assigned, not started**");
    expect(weekly).toContain("`assignedAt`");
  });

  it("has a run of loose quests take its list once, at most 6, accepted before the first commit (#Q4406)", async ({
    expect,
  }) => {
    const byName = Object.fromEntries(
      (await list()).map((it) => [it.name, it]),
    );
    const loose = byName["work-loose-quests"]!.text;
    expect(loose).toContain("at most 6, one at a time");
    expect(loose).toContain("It is read once and never again");
    expect(loose).toContain(
      "keep the first 6. The rest wait for the next run.",
    );
    expect(loose).toContain(
      "`quest_accept` every quest on the list now, before the first commit",
    );
    expect(loose).toContain("A quest filed while you work");
    // The unbounded loop is gone.
    expect(loose).not.toContain("Re-read the list each round");
    expect(loose).not.toContain("Read the list one last time");
    expect(loose).not.toContain("Repeat until no loose quest");
    expect(loose).not.toContain("`quest_accept` it before its first commit");
  });

  it("has every work prompt review its pull request with a sub-agent before it may merge, and lets a blocked quest not hold a run back (#Q4332)", async ({
    expect,
  }) => {
    const byName = Object.fromEntries(
      (await list()).map((it) => [it.name, it]),
    );
    for (const name of [
      "work-quest",
      "work-epic",
      "work-loose-quests",
      "work-feedback",
    ]) {
      const text = byName[name]!.text;
      expect(text).toContain("## The review, before the branch may land");
      expect(text).toContain("Never your own reasoning");
      expect(text).toContain("what the review found and what you fixed");
    }
    // The review comes before pushing and landing.
    const loose = byName["work-loose-quests"]!.text;
    expect(loose).toContain(
      "left with a comment, or tagged `needs-answer`, the run ends: read no new list. Review the run's branch (below)",
    );
    expect(loose).not.toContain("If it is empty, mark the pull request ready");
    expect(byName["work-epic"]!.text).toContain(
      "does not hold the branch back",
    );
    expect(byName["work-quest"]!.text).toContain(
      "leave the merge to Lore's landing run",
    );
  });

  it("has no work prompt merge or open a pull request: Quest Flow verifies locally and leaves landing to Lore (#Q4689, #Q5102)", async ({
    expect,
  }) => {
    const byName = Object.fromEntries(
      (await list()).map((it) => [it.name, it]),
    );
    for (const name of [
      "work-quest",
      "work-epic",
      "work-loose-quests",
      "work-feedback",
      "dependency-update",
      "vendor-sync",
    ]) {
      const text = byName[name]!.text;
      expect(text).toContain("leave the merge to Lore's landing run");
      expect(text).toContain("never open a pull request");
      expect(text).not.toContain("gh pr merge");
      expect(text).not.toContain("whether it has merged");
      expect(text).not.toContain("not on main yet");
      expect(text).not.toContain("If you are still there once it has merged");
      expect(text).not.toContain("waits for review:");
      expect(text).toContain("alepha verify");
      // A red of its own is fixed, bounded; only a check still red is left,
      // written where the owner looks.
      expect(text).toContain("At most 3 rounds.");
      expect(text).toContain(
        "Only a check still red after those rounds is left for the owner",
      );
      expect(text).toContain("`needs-answer`");
      // A red the base shares is the base's: its fix is a ready quest.
      expect(text).toContain("reproducing the failing step on");
      expect(text).toContain("comment on the quests of <branch> that");
      expect(text).not.toContain("ask Lore to land");
      expect(text).not.toContain('and merge it"');
    }
    // A run writes a stuck branch on its quests: dependency-update files
    // its own quest first (#Q5776).
    expect(byName["work-quest"]!.text).toContain(
      "write one comment on the quest with `quest_comment_add`",
    );
    expect(byName["vendor-sync"]!.text).toContain(
      "write one comment on the quest with `quest_comment_add`",
    );
    expect(byName["dependency-update"]!.text).toContain(
      "write one comment on each quest of the run with `quest_comment_add`",
    );
    // A completed quest or epic is landing until the merge.
    expect(byName["work-quest"]!.text).toContain(
      "The quest moves to `landing` until Lore's landing run fast-forwards it into main.",
    );
    expect(byName["work-epic"]!.text).toContain(
      "the epic is landing until Lore merges it",
    );
    // A landing item waiting on a fix: worked on its branch, never accepted
    // nor completed again.
    for (const name of ["work-quest", "work-epic"]) {
      const text = byName[name]!.text;
      expect(text).toContain("that is landing");
      expect(text).toContain("Never `quest_accept` and never `quest_complete`");
    }
  });

  it("freezes a built-in's words, while its source is the project's to change, on a row of its own", async ({
    expect,
  }) => {
    const update = (body: Record<string, unknown>) =>
      controller.updatePrompt.run(
        { params: { projectId: project.id, name: "security-check" }, body },
        { user: owner },
      );
    await expect(update({ text: "Mine" })).rejects.toThrow(
      "its text cannot change",
    );
    await expect(update({ title: "Mine" })).rejects.toThrow("its title");
    const changed = await update({ source: "write", ref: "main" });
    expect(changed).toMatchObject({
      builtin: true,
      source: "write",
      ref: "main",
    });
    expect(changed.text).toBe(registry.get("security-check")!.text);
    const stored = await rows.findMany({
      where: { projectId: { eq: project.id } },
    });
    expect(stored).toEqual([
      expect.objectContaining({
        name: "security-check",
        builtin: true,
        source: "write",
      }),
    ]);
    expect(stored[0]!.text).toBeUndefined();
    await expect(
      controller.deletePrompt.run(
        { params: { projectId: project.id, name: "security-check" } },
        { user: owner },
      ),
    ).rejects.toThrow("cannot be deleted");
  });

  it("creates, edits and deletes a custom prompt, checking its name, args and placeholders", async ({
    expect,
  }) => {
    const create = (body: Record<string, unknown>) =>
      controller.createPrompt.run(
        { params: { projectId: project.id }, body: body as never },
        { user: owner },
      );
    await expect(create({ name: "work-quest", text: "Hi" })).rejects.toThrow(
      "built-in prompt's name",
    );
    await expect(
      create({ name: "crash", text: "Look at {{quest.title}}" }),
    ).rejects.toThrow("declares no arg 'quest'");
    await expect(
      create({
        name: "crash",
        text: "Hi",
        args: [{ name: "quest", type: "quest", accepts: ["ready"] }],
      }),
    ).rejects.toThrow("not 'ready'");
    await expect(
      create({
        name: "crash",
        text: "{{quest.name}}",
        args: [{ name: "quest", type: "quest" }],
      }),
    ).rejects.toThrow("not 'name'");

    const created = await create({
      name: "crash",
      title: "Investigate a crash",
      text: "Investigate {{quest.reference}} in {{project}}.",
      args: [{ name: "quest", type: "quest", accepts: ["todo"] }],
      source: "read",
    });
    expect(created).toMatchObject({
      name: "crash",
      builtin: false,
      source: "read",
      permission: "machine:update",
      timeoutSeconds: 14_400,
      createdBy: owner.id,
    });
    await expect(create({ name: "crash", text: "Again" })).rejects.toThrow(
      "already exists",
    );
    const edited = await controller.updatePrompt.run(
      {
        params: { projectId: project.id, name: "crash" },
        body: { text: "Look at {{quest.title}}.", enabled: false },
      },
      { user: owner },
    );
    expect(edited).toMatchObject({
      text: "Look at {{quest.title}}.",
      enabled: false,
    });
    expect((await list()).at(-1)!.name).toBe("crash");
    await controller.deletePrompt.run(
      { params: { projectId: project.id, name: "crash" } },
      { user: owner },
    );
    expect((await list()).map((it) => it.name)).not.toContain("crash");
  });

  it("takes a choice arg: two slugs at least, rendered as {{bump.value}}, listed in its select, a value outside the list refused (#Q4415)", async ({
    expect,
  }) => {
    const create = (args: unknown) =>
      controller.createPrompt.run(
        {
          params: { projectId: project.id },
          body: {
            name: "release",
            text: "Release with a {{bump.value}} bump in {{project}}.",
            args,
          } as never,
        },
        { user: owner },
      );
    await expect(
      create([{ name: "bump", type: "choice", accepts: ["minor"] }]),
    ).rejects.toThrow("at least two options");
    await expect(create([{ name: "bump", type: "choice" }])).rejects.toThrow(
      "at least two options",
    );
    await expect(
      create([{ name: "bump", type: "choice", accepts: ["minor", "Patch"] }]),
    ).rejects.toThrow("'Patch' is not a slug");
    await expect(
      create([{ name: "bump", type: "choice", accepts: ["minor", "minor"] }]),
    ).rejects.toThrow("an option twice");

    const created = await create([
      { name: "bump", type: "choice", accepts: ["minor", "patch", "major"] },
    ]);
    expect(created.args).toEqual([
      { name: "bump", type: "choice", accepts: ["minor", "patch", "major"] },
    ]);

    const rendered = await render("release", { bump: "patch" });
    expect(rendered.text).toBe("Release with a patch bump in Acme.");
    await expect(render("release", { bump: "huge" })).rejects.toThrow(
      "is one of minor, patch, major, not 'huge'",
    );
    await expect(render("release", {})).rejects.toThrow(
      "The arg 'bump' (choice) is missing",
    );

    const options = await controller.listPromptArgOptions.run(
      { params: { projectId: project.id, name: "release", arg: "bump" } },
      { user: owner },
    );
    expect(options.items.map((it) => it.value)).toEqual([
      "minor",
      "patch",
      "major",
    ]);
  });

  it("takes a release arg by its tag, lists the ones it accepts, and refuses a published one (#Q6101)", async ({
    expect,
  }) => {
    const table = alepha.inject(PromptRows).releases;
    await table.create({
      projectId: project.id,
      number: 1,
      tag: "1.0.0",
      title: "1.0.0",
      releasedAt: new Date().toISOString(),
    });
    const open = await table.create({
      projectId: project.id,
      number: 2,
      tag: "1.1.0",
      title: "Winter",
    });
    await table.create({
      projectId: project.id,
      number: 3,
      title: "Untagged",
    });
    await controller.createPrompt.run(
      {
        params: { projectId: project.id },
        body: {
          name: "ship",
          text: "{{version.tag}}|{{version.title}}|{{version.url}}|{{version.number}}|{{version.id}}",
          args: [{ name: "version", type: "release", accepts: ["open"] }],
          pins: ["releases", "release"],
        },
      },
      { user: owner },
    );
    const { text } = await render("ship", { version: "1.1.0" });
    const [tag, title, url, number, id] = text.split("|");
    expect([tag, title, number, id]).toEqual([
      "1.1.0",
      "Winter",
      "2",
      String(open.id),
    ]);
    expect(url).toMatch(/\/releases\/1\.1\.0$/);

    await expect(render("ship", { version: "1.0.0" })).rejects.toThrow(
      "accepts a release open",
    );
    await expect(render("ship", { version: "9.9.9" })).rejects.toThrow(
      "no release 9.9.9",
    );
    const options = await controller.listPromptArgOptions.run(
      { params: { projectId: project.id, name: "ship", arg: "version" } },
      { user: owner },
    );
    expect(options.items).toEqual([{ value: "1.1.0", label: "1.1.0 Winter" }]);
  });

  it("duplicates a built-in into a custom prompt with the same text, args, accepted statuses and source", async ({
    expect,
  }) => {
    const copy = await controller.duplicatePrompt.run(
      {
        params: { projectId: project.id, name: "work-quest" },
        body: { name: "my-work" },
      },
      { user: owner },
    );
    const original = (await list()).find((it) => it.name === "work-quest")!;
    expect(copy).toMatchObject({
      name: "my-work",
      builtin: false,
      title: original.title,
      text: original.text,
      args: original.args,
      source: "write",
    });
  });

  it("renders a prompt with its args read from the project, and refuses an item its arg does not accept", async ({
    expect,
  }) => {
    const todo = await createTestQuest(alepha, project, {
      title: "Fix {{quest.url}} handling",
    });
    const { text } = await render("work-quest", { quest: `#Q${todo.shortId}` });
    expect(text).toContain(`Work on quest #Q${todo.shortId}`);
    // A placeholder inside a value is never expanded.
    expect(text).toContain('"Fix {{quest.url}} handling"');
    expect(text).toContain(`/quests/${todo.shortId}`);
    expect(text).toContain('Lore project "Acme"');

    const done = await createTestQuest(alepha, project, {
      acceptedAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
    });
    await expect(
      render("work-quest", { quest: String(done.shortId) }),
    ).rejects.toThrow("accepts a quest todo or in_progress");
    await expect(render("work-quest", {})).rejects.toThrow(
      "The arg 'quest' (quest) is missing",
    );
    await expect(render("work-quest", { quest: "9999" })).rejects.toThrow(
      "no quest 9999",
    );

    const completed = await createTestEpic(alepha, project, {
      status: "completed",
    });
    await expect(
      render("review-epic", { epic: `#E${completed.number}` }),
    ).rejects.toThrow("accepts a epic draft or ready");
    const draft = await createTestEpic(alepha, project, { title: "Big plan" });
    expect(
      (await render("review-epic", { epic: String(draft.number) })).text,
    ).toContain(`Review the plan of epic #E${draft.number} "Big plan"`);
  });

  it("fills a member arg with the caller when it is left out", async ({
    expect,
  }) => {
    await controller.createPrompt.run(
      {
        params: { projectId: project.id },
        body: {
          name: "mail-me",
          text: "Write to {{member.name}} ({{member.id}}).",
          args: [{ name: "member", type: "member" }],
        },
      },
      { user: owner },
    );
    const { text } = await render("mail-me", {});
    expect(text).toContain(`(${owner.id})`);
  });

  it("is written with prompt:manage, which the Admin holds and a Member does not, and read and rendered by every member", async ({
    expect,
  }) => {
    expect(LorePermissions.OWNER_TODAY).toContain("prompt:manage");
    expect(LorePermissions.MEMBER_DEFAULT).not.toContain("prompt:manage");
    const user = await entities.users.create({});
    await createTestMember(alepha, project, user.id, { rank: "member" });
    const member: UserAccountToken = { id: user.id, roles: ["user"] };
    expect(
      (
        await controller.listPrompts.run(
          { params: { projectId: project.id } },
          { user: member },
        )
      ).items.length,
    ).toBe(12);
    expect((await render("triage", {}, member)).text).toContain(
      "Triage the whole feedback inbox",
    );
    await expect(
      controller.createPrompt.run(
        {
          params: { projectId: project.id },
          body: { name: "mine", text: "Hi" },
        },
        { user: member },
      ),
    ).rejects.toThrow();
  });

  it("moves prompts in a project merge: a custom name the target uses is renamed, the target's built-in row stands", async ({
    expect,
  }) => {
    const source = await createTestProject(alepha);
    for (const projectId of [project.id, source.id]) {
      await rows.create({ projectId, name: "nightly", text: "Hi" });
      await rows.create({
        projectId,
        name: "work-quest",
        builtin: true,
        source: projectId === project.id ? "read" : "none",
      });
    }
    await merge.merge(source.id, project.id);
    const merged = await rows.findMany({
      where: { projectId: { eq: project.id } },
    });
    expect(merged.map((it) => it.name).sort()).toEqual([
      "nightly",
      "nightly-2",
      "work-quest",
    ]);
    expect(merged.find((it) => it.name === "work-quest")!.source).toBe("read");
  });

  it("gives a custom prompt's name to a new built-in: one row with its trigger, the words kept under another name (#Q6878)", async ({
    expect,
  }) => {
    const other = await createTestProject(alepha);
    const mine = {
      name: "tidy-up",
      title: "Our tidy-up",
      description: "What we tidy",
      text: "Tidy {{area.value}}",
      args: [
        { name: "area", type: "choice" as const, accepts: ["docs", "code"] },
      ],
      source: "write" as const,
      concurrency: "queue" as const,
      branch: "batch" as const,
      createdBy: owner.id,
    };
    const jobId = "00000000-0000-4000-8000-000000000001";
    await rows.create({
      ...mine,
      projectId: project.id,
      schedule: "daily",
      dailyHour: 7,
      nextRunAt: "2030-01-01T07:00:00.000Z",
      argValues: { area: "code" },
      model: "opus",
      pins: ["quests"],
      lastJobId: jobId,
    });
    await rows.create({
      projectId: project.id,
      name: "tidy-up-custom",
      text: "Taken",
    });
    await rows.create({ ...mine, projectId: other.id });
    registry.register({
      name: "tidy-up",
      title: "Tidy up",
      description: "Lore's own",
      args: [],
      source: "read",
      permission: "machine:update",
      text: "Lore tidies",
      oneShot: true,
    });

    const shadowed = alepha.inject(ShadowedPrompts);
    // Two replicas starting together split each row once.
    const counts = await Promise.all([shadowed.repair(), shadowed.repair()]);
    expect(counts[0]! + counts[1]!).toBe(2);
    expect(await shadowed.repair()).toBe(0);

    const items = (await list()).filter((it) => it.name.startsWith("tidy-up"));
    expect(items.map((it) => it.name)).toEqual([
      "tidy-up",
      "tidy-up-custom",
      "tidy-up-custom-2",
    ]);
    expect(items[0]).toMatchObject({
      builtin: true,
      title: "Tidy up",
      text: "Lore tidies",
      concurrency: "unique",
      source: "write",
      model: "opus",
      on: "daily@7",
      nextRunAt: "2030-01-01T07:00:00.000Z",
      pins: ["quests"],
      lastJobId: jobId,
    });
    expect(items[0]!.branch).toBeUndefined();
    // The built-in has no such arg: its trigger can still be written.
    expect(items[0]!.argValues).toBeUndefined();
    expect(items[2]).toMatchObject({
      builtin: false,
      title: "Our tidy-up",
      description: "What we tidy",
      text: "Tidy {{area.value}}",
      args: mine.args,
      concurrency: "queue",
      branch: "batch",
      source: "write",
      model: "opus",
      argValues: { area: "code" },
      on: "manual",
      pins: [],
      createdBy: owner.id,
    });
    expect(items[2]!.nextRunAt).toBeUndefined();
    expect(items[2]!.lastJobId).toBeUndefined();
    await controller.updatePrompt.run(
      {
        params: { projectId: project.id, name: "tidy-up" },
        body: { on: "daily@8" },
      },
      { user: owner },
    );
    await controller.deletePrompt.run(
      { params: { projectId: project.id, name: "tidy-up-custom-2" } },
      { user: owner },
    );
    expect((await list()).map((it) => it.name)).not.toContain(
      "tidy-up-custom-2",
    );
    const theirs = await rows.findMany({
      where: { projectId: { eq: other.id } },
      orderBy: { column: "name", direction: "asc" },
    });
    expect(theirs.map((it) => [it.name, it.builtin])).toEqual([
      ["tidy-up", true],
      ["tidy-up-custom", false],
    ]);
  });

  it("only renames a custom prompt, trigger included, when the new built-in cannot take its trigger or the project cannot use it (#Q6878)", async ({
    expect,
  }) => {
    for (const name of ["needs-arg", "needs-option"]) {
      await rows.create({
        projectId: project.id,
        name,
        text: "Ours",
        schedule: "daily",
        dailyHour: 7,
        nextRunAt: "2030-01-01T07:00:00.000Z",
      });
      registry.register({
        name,
        title: name,
        description: "Lore's own",
        args: name === "needs-arg" ? [{ name: "quest", type: "quest" }] : [],
        ...(name === "needs-option"
          ? { needs: { capability: "plan", option: "requirements" } }
          : {}),
        source: "read",
        permission: "machine:update",
        text: "Lore's",
        oneShot: true,
      });
    }
    expect(await alepha.inject(ShadowedPrompts).repair()).toBe(2);
    const items = (await list()).filter((it) => it.name.startsWith("needs-"));
    expect(items.map((it) => [it.name, it.builtin, it.on, it.text])).toEqual([
      ["needs-arg", true, "manual", "Lore's"],
      ["needs-arg-custom", false, "daily@7", "Ours"],
      ["needs-option-custom", false, "daily@7", "Ours"],
    ]);
  });

  it("tells built-in write prompts to stay in a Bay-prepared job worktree, a batch on one b/<job> branch (#Q5426, #Q5776, #Q5816)", async ({
    expect,
  }) => {
    const quest = await createTestQuest(alepha, project, { title: "Fix bug" });
    const epic = await createTestEpic(alepha, project, {
      title: "Ready epic",
      status: "ready",
    });
    const [workQuest, workEpic, loose] = await Promise.all([
      render("work-quest", { quest: String(quest.shortId) }),
      render("work-epic", { epic: String(epic.number) }),
      render("work-loose-quests", {}),
    ]);
    const byName = Object.fromEntries(
      (await list()).map((it) => [it.name, it]),
    );
    const feedback = byName["work-feedback"]!.text;
    for (const text of [workQuest.text, workEpic.text]) {
      expect(text).toContain("Bay-prepared job worktree");
      expect(text).toContain("do not create a nested worktree");
      expect(text).toContain("do not cut or rename the branch");
      expect(text).toContain("leave removal to Bay");
      expect(text).not.toContain("lore/job-");
    }
    expect(workQuest.text).toContain(`(on branch \`q/${quest.shortId}\``);
    expect(workEpic.text).toContain(`(on branch \`e/${epic.number}\`)`);
    // A run on several quests, or on one it files, works on its one
    // `b/<job>` branch, one commit per quest (#Q5816). A local run of loose
    // quests names its own as it accepts (#Q5971).
    expect(loose.text).toContain("pass your branch as its `branch` each time");
    const deps = byName["dependency-update"]!.text;
    const vendor = byName["vendor-sync"]!.text;
    for (const text of [loose.text, feedback, deps, vendor]) {
      expect(text).toContain("Bay-prepared job worktree");
      expect(text).toContain("(on the run's branch `b/<job>`)");
      expect(text).toContain("do not cut or rename the branch");
      expect(text).toContain("leave removal to Bay");
      expect(text).not.toContain("scratch/job-");
      expect(text).not.toContain("lore/job-");
    }
    expect(loose.text).toContain("**One branch, one commit per quest**");
    // A fix is squashed into its quest's commit (#Q6940).
    expect(loose.text).toContain("git rebase -i --autosquash origin/main");
    expect(loose.text).not.toContain("q/<id>");
    expect(feedback).not.toContain("git switch -c q/<questNumber>");
    // Pasted into a primary checkout, it cuts a branch and names it as it
    // accepts the quest it filed (#Q6368).
    expect(deps).toContain("cut from the latest default branch and named `b/`");
    expect(deps).toContain("`quest_accept` the quest with that branch");
    expect(deps).not.toContain("`accept: true`");
    expect(deps).not.toContain("q/<id>");
    for (const name of [
      "work-loose-quests",
      "work-feedback",
      "dependency-update",
      "vendor-sync",
    ]) {
      expect(byName[name]!.description).toContain("b/<job>");
    }
  });

  it("marks options needing a confirmation and names a pipeline, never on a prompt that writes code (#Q6102)", async ({
    expect,
  }) => {
    const create = (
      name: string,
      args: PromptArg[],
      more: Record<string, unknown> = {},
    ) =>
      controller.createPrompt.run(
        {
          params: { projectId: project.id },
          body: { name, text: "Ship it.", args, ...more } as never,
        },
        { user: owner },
      );
    const mode = (over: Partial<PromptArg> = {}): PromptArg => ({
      name: "mode",
      type: "choice",
      accepts: ["dry-run", "real"],
      confirm: ["real"],
      ...over,
    });
    await expect(
      create("ship", [mode({ confirm: ["dry-run"] })]),
    ).rejects.toThrow("is the default");
    await expect(
      create("ship", [mode({ confirm: ["other"] })]),
    ).rejects.toThrow("no option 'other'");
    await expect(
      create("ship", [{ name: "quest", type: "quest", confirm: ["todo"] }]),
    ).rejects.toThrow("asks for no confirmation");
    await expect(create("ship", [mode()], { source: "write" })).rejects.toThrow(
      "cannot have the source write",
    );
    await expect(
      create("ship", [], { source: "write", pipeline: "release" }),
    ).rejects.toThrow("cannot have the source write");

    const made = await create("ship", [mode()], { pipeline: "release" });
    expect(made).toMatchObject({ pipeline: "release", args: [mode()] });
    const update = (name: string, body: Record<string, unknown>) =>
      controller.updatePrompt.run(
        { params: { projectId: project.id, name }, body: body as never },
        { user: owner },
      );
    await expect(update("ship", { source: "write" })).rejects.toThrow(
      "cannot have the source write",
    );
    const cleared = await update("ship", { pipeline: null });
    expect(cleared.pipeline).toBeUndefined();
    await expect(
      update("work-quest", { pipeline: "release" }),
    ).rejects.toThrow();
  });
});
