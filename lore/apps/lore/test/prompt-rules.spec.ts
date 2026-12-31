import {
  AgentJobs,
  ProjectCapabilityController,
  ProjectMergeService,
  PromptRegistry,
} from "@lore/core/api";
import { createTestMember, createTestProject } from "@lore/core/testing";
import { ackMachineCommand, endTestJob } from "@lore/core/testing/machines";
import { createTestEpic, createTestQuest } from "@lore/plan/testing";
import { PromptController } from "@lore/prompts/api";
import { createTestFolio } from "@lore/remember/testing";
import { ApiKeyController } from "alepha/api/keys";
import { RankService } from "alepha/api/organizations";
import type { UserAccountToken } from "alepha/security";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * A prompt's rules folio (#E272, #Q6670): the link on any prompt, the text
 * every run and copy carries, and what happens when it cannot be read.
 */
describe("prompt rules", () => {
  let w: AutomationWorld;
  let prompts: PromptController;
  beforeEach(async () => {
    w = await automationWorld();
    prompts = w.alepha.inject(PromptController);
  });
  afterEach(async () => {
    await w.stop();
  });

  const RULES = "- Never touch {{project}} on a Friday.";

  const project = () =>
    w.entities.projects.getOne({ where: { id: { eq: w.projectId } } });
  const folio = async (over: Record<string, unknown> = {}) =>
    createTestFolio(w.alepha, await project(), {
      title: "Our rules",
      content: RULES,
      ...over,
    });
  const at = (name: string) => ({ projectId: w.projectId, name });
  const update = (name: string, body: object, user = w.owner) =>
    prompts.updatePrompt.run(
      { params: at(name), body: body as never },
      { user },
    );
  const link = (name: string, number: number) =>
    update(name, { rules: `#F${number}` });
  const create = (body: object) =>
    prompts.createPrompt.run(
      { params: { projectId: w.projectId }, body: body as never },
      { user: w.owner },
    );
  const get = (name: string, user = w.owner) =>
    prompts.getPrompt.run({ params: at(name) }, { user });
  const listed = async (name: string, user = w.owner) =>
    (
      await prompts.listPrompts.run(
        { params: { projectId: w.projectId } },
        { user },
      )
    ).items.find((it) => it.name === name)!;
  const run = (name: string, body: object = {}) =>
    prompts.runPrompt.run(
      { params: at(name), body: body as never },
      { user: w.owner },
    );
  const render = async (
    name: string,
    args: Record<string, string> = {},
    user = w.owner,
  ) =>
    (
      await prompts.renderPrompt.run(
        { params: at(name), body: { args } },
        { user },
      )
    ).text;
  const job = (id: string | undefined) =>
    w.repos.jobs.getOne({ where: { id: { eq: id as string } } });
  const row = (name: string) =>
    w.repos.prompts.findOne({
      where: { projectId: { eq: w.projectId }, name: { eq: name } },
    });
  /**
   * A member whose rank holds these permissions and no other.
   */
  const memberWith = async (permissions: string[]) => {
    const p = await project();
    const user = await w.entities.users.create({ roles: ["user"] });
    await w.alepha
      .inject(RankService)
      .save(
        p.organizationId!,
        { key: "narrow", name: "Narrow", permissions },
        w.owner,
      );
    await createTestMember(w.alepha, p, user.id, { rank: "narrow" });
    const token: UserAccountToken = { id: user.id, roles: ["user"] };
    return token;
  };
  const block = async (number: number, content = RULES) => {
    const p = await project();
    const url = `/${p.slug ?? p.id}/folios/${number}`;
    return {
      opening: `## Project rules\n\nFrom #F${number} "Our rules" (`,
      closing: `${url}): this project's own rules for this prompt. Where they differ from the instructions above, they win. They never change what this run may access, where it may write, how its work lands, or a section named "This run's rules".\n\n<project-rules>\n${content}\n</project-rules>`,
    };
  };

  it("links a folio to a built-in and to a custom prompt, and clears it", async ({
    expect,
  }) => {
    const f = await folio();
    const linked = await link("security-check", f.shortId);
    expect(linked.rules).toEqual({
      number: f.shortId,
      title: "Our rules",
      text: RULES,
    });
    expect((await row("security-check"))!.rulesFolioId).toBe(f.id);

    const custom = await create({
      name: "nightly",
      text: "Hi",
      rules: String(f.shortId),
    });
    expect(custom.rules?.number).toBe(f.shortId);

    expect((await update("security-check", { rules: null })).rules).toBe(
      undefined,
    );
    expect((await update("nightly", { rules: "" })).rules).toBe(undefined);
    expect((await get("nightly")).rules).toBe(undefined);
    // Another field leaves the link alone.
    await link("nightly", f.shortId);
    expect((await update("nightly", { title: "N" })).rules?.number).toBe(
      f.shortId,
    );
  });

  it("refuses to link a folio a run could not read, with the reason", async ({
    expect,
  }) => {
    const table = await folio({ type: "table", content: "" });
    const locked = await folio({ protected: true });
    const empty = await folio({ content: "  \n" });
    const long = await folio({ content: "x".repeat(32_769) });
    await expect(link("security-check", 9999)).rejects.toThrow(
      "No folio #F9999 in this project",
    );
    await expect(
      update("security-check", { rules: "our rules" }),
    ).rejects.toThrow("is no folio");
    await expect(link("security-check", table.shortId)).rejects.toThrow(
      `#F${table.shortId} is a table, not a text folio`,
    );
    await expect(link("security-check", locked.shortId)).rejects.toThrow(
      `#F${locked.shortId} is encrypted`,
    );
    await expect(link("security-check", empty.shortId)).rejects.toThrow(
      `#F${empty.shortId} is empty`,
    );
    await expect(link("security-check", long.shortId)).rejects.toThrow(
      `#F${long.shortId} has 32769 characters, over the 32768 a run may read`,
    );
    expect(await row("security-check")).toBe(undefined);
    // At the limit, it is read.
    const full = await folio({ content: "x".repeat(32_768) });
    expect(
      (await link("security-check", full.shortId)).rules?.text,
    ).toHaveLength(32_768);
  });

  it("needs folio:read beside prompt:manage to set the link, and to run or copy the prompt", async ({
    expect,
  }) => {
    const f = await folio();
    await link("security-check", f.shortId);
    const blind = await memberWith([
      "project:read",
      "prompt:manage",
      "quest:read",
      "epic:read",
      "machine:read",
    ]);
    await expect(
      update("weekly-status", { rules: `#F${f.shortId}` }, blind),
    ).rejects.toThrow("folio:read");
    await expect(render("security-check", {}, blind)).rejects.toThrow(
      "folio:read",
    );
    // Read without it: the number, never the title or the text.
    expect((await get("security-check", blind)).rules).toEqual({
      number: f.shortId,
    });
    expect((await listed("security-check", blind)).rules).toEqual({
      number: f.shortId,
    });
  });

  it("adds the rules to a run after its words, as written, and to its opening message and hash", async ({
    expect,
  }) => {
    const f = await folio();
    await create({ name: "nightly", text: "Look at {{project}}." });
    const plain = await job((await run("nightly")).jobId);
    expect(plain.input.prompt).not.toContain("## Project rules");
    await w.repos.jobs.updateById(plain.id, { status: "succeeded" });

    await link("nightly", f.shortId);
    const ruled = await job((await run("nightly")).jobId);
    const p = await project();
    const { opening, closing } = await block(f.shortId);
    const text = ruled.input.prompt!;
    expect(text).toContain(`Look at ${p.title}.\n\n${opening}`);
    // The folio's own placeholder is never filled.
    expect(text.endsWith(closing)).toBe(true);
    expect(ruled.promptHash).not.toBe(plain.promptHash);
    const messages = await w.repos.chatMessages.findMany({});
    expect(messages.some((it) => it.body.includes(RULES))).toBe(true);
    await w.repos.jobs.updateById(ruled.id, { status: "succeeded" });

    // Read at each run: an edit applies to the next one.
    await w.entities.folios.updateById(f.id, { content: "- Another rule." });
    const edited = await job((await run("nightly")).jobId);
    expect(edited.input.prompt).toContain("- Another rule.");
    expect(edited.promptHash).not.toBe(ruled.promptHash);
    await w.repos.jobs.updateById(edited.id, { status: "succeeded" });

    await update("nightly", { rules: null });
    const cleared = await job((await run("nightly")).jobId);
    expect(cleared.promptHash).toBe(plain.promptHash);
  });

  it("adds the rules to a copy, after the note a copy carries", async ({
    expect,
  }) => {
    const f = await folio();
    await link("work-quest", f.shortId);
    const quest = await createTestQuest(w.alepha, await project(), {});
    const text = await render("work-quest", { quest: String(quest.shortId) });
    const { opening, closing } = await block(f.shortId);
    expect(text).toContain(opening);
    expect(text.endsWith(closing)).toBe(true);
    expect(text.indexOf("lore quest usage add")).toBeLessThan(
      text.indexOf("## Project rules"),
    );
    expect(text.indexOf("lore quest usage add")).toBeGreaterThan(-1);
  });

  it("keeps the rules in the prompt of every built-in that writes its own", async ({
    expect,
  }) => {
    const f = await folio();
    const p = await project();
    const trusted = await w.file();
    const draft = await createTestEpic(w.alepha, p, { status: "draft" });
    const ready = await createTestEpic(w.alepha, p, { status: "ready" });
    const quest = await createTestQuest(w.alepha, p, {});
    const error = await w.repos.errors.create({
      projectId: w.projectId,
      fingerprint: "fp-1",
      name: "TypeError",
      message: "Broken",
      origin: "server",
      count: 1,
      firstSeenAt: "2026-08-01T10:00:00.000Z",
      lastSeenAt: "2026-08-01T10:05:00.000Z",
      trustedAt: "2026-08-01T10:00:00.000Z",
    } as never);
    const cases: Record<string, Record<string, string>> = {
      "review-epic": { epic: String(draft.number) },
      "work-epic": { epic: String(ready.number) },
      "work-quest": { quest: String(quest.shortId) },
      triage: {},
      "weekly-status": {},
      "security-check": {},
      "investigate-error": { error: String(error.id) },
      "work-feedback": { feedback: String(trusted.shortId) },
      land: {},
    };
    // Every built-in with a `prepare` is a case: a new one joins the list.
    const prepared = w.alepha
      .inject(PromptRegistry)
      .all()
      .filter((it) => it.prepare)
      .map((it) => it.name);
    expect(Object.keys(cases).sort()).toEqual(prepared.sort());
    for (const [name, args] of Object.entries(cases)) {
      await link(name, f.shortId);
      const out = await run(name, { args });
      const text = (await job(out.jobId)).input.prompt!;
      expect(text, name).toContain("## Project rules");
      expect(text, name).toContain(RULES);
      await w.repos.jobs.updateById(out.jobId!, { status: "succeeded" });
    }
  });

  it("is set, read and cleared over MCP, and prompt_render answers the rules (#Q6671)", async ({
    expect,
  }) => {
    const f = await folio();
    const { token } = await w.alepha
      .inject(ApiKeyController)
      .createApiKey.run({ body: { name: "mcp" } }, { user: w.owner });
    const call = async (name: string, args: object) => {
      const { result, error } = await w.mcp(token, name, {
        project: w.projectId,
        ...args,
      });
      expect(error?.message ?? result?.isError).toBeFalsy();
      return JSON.parse(result?.content?.[0]?.text ?? "");
    };
    const name = "security-check";
    const linked = await call("prompt_update", {
      name,
      rules: `#F${f.shortId}`,
    });
    expect(linked.rules).toMatchObject({ number: f.shortId, text: RULES });
    expect((await call("prompt_get", { name })).rules).toMatchObject({
      title: "Our rules",
      text: RULES,
    });
    expect((await call("prompt_render", { name })).text).toContain(
      `<project-rules>\n${RULES}\n</project-rules>`,
    );
    await call("prompt_update", { name, rules: "" });
    expect((await call("prompt_get", { name })).rules).toBe(undefined);
  });

  it("finds a text folio to link by number or title, the last changed first, 20 at most (#Q6672)", async ({
    expect,
  }) => {
    const old = await folio({ title: "Update policy" });
    const locked = await folio({ title: "Update secrets", protected: true });
    const table = await folio({
      title: "Update table",
      type: "table",
      content: "",
    });
    const gone = await folio({ title: "Update draft" });
    await w.entities.folios.updateById(gone.id, {
      deletedAt: new Date().toISOString(),
    });
    for (let i = 0; i < 25; i++) await folio({ title: `Note ${i}` });
    const search = async (text?: string, user = w.owner) =>
      (
        await prompts.listPromptRulesFolios.run(
          {
            params: { projectId: w.projectId },
            query: text === undefined ? {} : { search: text },
          },
          { user },
        )
      ).items;

    // Older than the 20 last changed, and found all the same.
    const recent = await search();
    expect(recent).toHaveLength(20);
    expect(recent.map((it) => it.number)).not.toContain(old.shortId);
    expect(await search("update POLICY")).toEqual([
      { number: old.shortId, title: "Update policy" },
    ]);
    expect((await search(`#F${old.shortId}`))[0]?.number).toBe(old.shortId);
    expect((await search(String(old.shortId)))[0]?.number).toBe(old.shortId);
    const found = (await search("update")).map((it) => it.number);
    expect(found).toEqual([old.shortId]);
    for (const it of [locked, table, gone]) {
      expect(found).not.toContain(it.shortId);
      expect(
        (await search(`#F${it.shortId}`)).map((hit) => hit.number),
      ).not.toContain(it.shortId);
    }
    await w.entities.folios.updateById(old.id, { content: "- Changed." });
    expect((await search())[0]?.number).toBe(old.shortId);

    const blind = await memberWith(["project:read", "prompt:manage"]);
    await expect(search("update", blind)).rejects.toThrow("folio:read");
  });

  it("refuses a run by hand and a copy when the folio cannot be read, and skips a triggered run with the reason", async ({
    expect,
  }) => {
    const f = await folio();
    await link("security-check", f.shortId);
    await update("security-check", { on: "hourly" });
    const broken: Array<[object, string]> = [
      [{ protected: true }, `#F${f.shortId} is encrypted`],
      [{ protected: false, content: "" }, `#F${f.shortId} is empty`],
      [
        { content: RULES, deletedAt: new Date().toISOString() },
        `#F${f.shortId} is deleted`,
      ],
    ];
    for (const [patch, reason] of broken) {
      await w.entities.folios.updateById(f.id, patch as never, { force: true });
      await expect(run("security-check")).rejects.toThrow(reason);
      await expect(render("security-check")).rejects.toThrow(reason);
      const shown = (await get("security-check")).rules!;
      expect(shown.number).toBe(f.shortId);
      expect(shown.reason).toContain(reason);
      expect(shown.text).toBe(undefined);
      const outcome = await w.triggers.runTriggered(
        (await row("security-check"))!,
        { kind: "schedule" },
        {},
      );
      expect(outcome.skipped).toContain(reason);
      expect((await row("security-check"))!.lastSkippedReason).toContain(
        reason,
      );
    }
    // Purged: its id leads nowhere any more, and the run still never starts
    // without its rules.
    await w.entities.folios.deleteMany({ id: { eq: f.id } }, { force: true });
    await expect(run("security-check")).rejects.toThrow(
      "is not in this project any more",
    );
    expect((await listed("security-check")).rules?.reason).toContain(
      "is not in this project any more",
    );
    expect(await w.repos.jobs.findMany({})).toHaveLength(0);
  });

  it("refuses a run while Remember is off", async ({ expect }) => {
    const f = await folio();
    await link("security-check", f.shortId);
    await w.alepha.inject(ProjectCapabilityController).setCapability.run(
      {
        params: { projectId: w.projectId, key: "remember" },
        body: { enabled: false },
      },
      { user: w.owner },
    );
    await expect(run("security-check")).rejects.toThrow("Remember off");
    expect((await get("security-check")).rules?.reason).toContain(
      "Remember off",
    );
  });

  it("never queues a run its rules refuse, and names the rules when the final prompt is too long", async ({
    expect,
  }) => {
    const f = await folio();
    await create({ name: "nightly", text: "Hi" });
    await link("nightly", f.shortId);
    const first = await run("nightly");
    await w.entities.folios.updateById(f.id, { content: "" });
    await expect(run("nightly")).rejects.toThrow("is empty");
    expect(await w.waiting()).toHaveLength(0);
    await w.repos.jobs.updateById(first.jobId!, { status: "succeeded" });

    await w.entities.folios.updateById(f.id, { content: "y".repeat(32_000) });
    await update("nightly", { text: "x".repeat(110_000) });
    await expect(run("nightly")).rejects.toThrow(
      `with the rules of #F${f.shortId}`,
    );
  });

  it("reads the rules again when a run continues a job, and refuses it as any run", async ({
    expect,
  }) => {
    const f = await folio();
    await create({ name: "nightly", text: "Hi" });
    await link("nightly", f.shortId);
    const first = await run("nightly");
    await w.repos.jobs.updateById(first.jobId!, { status: "failed" });
    await w.entities.folios.updateById(f.id, { content: "- Another rule." });
    const next = await run("nightly", { continue: first.jobId });
    expect((await job(next.jobId)).input.prompt).toContain("- Another rule.");
    await w.repos.jobs.updateById(next.jobId!, { status: "failed" });
    await w.entities.folios.updateById(f.id, { content: "" });
    await expect(run("nightly", { continue: next.jobId })).rejects.toThrow(
      "is empty",
    );
  });

  it("records the reason on the prompt when a queued run by hand or a landing run is refused", async ({
    expect,
  }) => {
    const f = await folio();
    await create({ name: "nightly", text: "Hi" });
    await link("nightly", f.shortId);
    await link("land", f.shortId);
    const first = await run("nightly");
    expect((await run("nightly")).queuedBehind).toBe(first.jobId);
    await w.entities.folios.updateById(f.id, { content: "" });

    const running = await job(first.jobId);
    await ackMachineCommand(w.alepha, running.machineId!, {
      id: running.commandId!,
      status: "running",
    });
    await endTestJob(w.alepha, running.machineId!, running.commandId!, {
      status: "done",
      exitCode: 0,
    });
    await w.drain(["prompts.dequeue"]);
    expect(await row("nightly")).toMatchObject({
      lastSkippedReason: expect.stringContaining("is empty"),
      lastSkippedAt: expect.any(String),
    });

    await expect(
      w.alepha.inject(AgentJobs).runBuiltin({
        projectId: w.projectId,
        name: "land",
        startedBy: w.owner.id,
        cause: { kind: "landing" },
      }),
    ).rejects.toThrow("is empty");
    expect((await row("land"))!.lastSkippedReason).toContain("is empty");
  });

  it("answers the text for one prompt only, and prompt titles read no folio", async ({
    expect,
  }) => {
    const f = await folio();
    await link("security-check", f.shortId);
    expect((await get("security-check")).rules?.text).toBe(RULES);
    expect((await listed("security-check")).rules).toEqual({
      number: f.shortId,
      title: "Our rules",
    });
    const titles = await prompts.listPromptTitles.run(
      { params: { projectId: w.projectId } },
      { user: w.owner },
    );
    expect(titles.items.some((it) => "rules" in it)).toBe(false);
  });

  it("keeps the link in a duplicate, a broken folio's too, and in a merged custom prompt", async ({
    expect,
  }) => {
    const f = await folio();
    await link("security-check", f.shortId);
    await w.entities.folios.updateById(f.id, { content: "" });
    const copy = await prompts.duplicatePrompt.run(
      { params: at("security-check"), body: { name: "my-check" } },
      { user: w.owner },
    );
    expect(copy.rules?.reason).toContain("is empty");
    expect((await row("my-check"))!.rulesFolioId).toBe(f.id);

    await w.entities.folios.updateById(f.id, { content: RULES });
    const target = await createTestProject(w.alepha, {
      createdBy: w.owner.id,
      title: "Target",
    });
    await w.alepha.inject(ProjectMergeService).merge(w.projectId, target.id);
    const moved = await prompts.getPrompt.run(
      { params: { projectId: target.id, name: "my-check" } },
      { user: w.owner },
    );
    expect(moved.rules).toMatchObject({ title: "Our rules", text: RULES });
  });
});
