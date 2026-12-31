import { createTestMember } from "@lore/core/testing";
import { ackMachineCommand, endTestJob } from "@lore/core/testing/machines";
import { PromptReplyMail, PromptRunService } from "@lore/prompts/api";
import { MemoryEmailProvider } from "alepha/email";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * A `member` arg emails the run's final reply (#E174, #Q4278): weekly status
 * sent to a member, the reply rendered, the job's page linked; nothing for a
 * failed run, nor for a member who left, whose job says why.
 */
describe("a run's reply by email", () => {
  let w: AutomationWorld;
  beforeEach(async () => {
    w = await automationWorld();
    await w.entities.users.updateById(w.owner.id, {
      roles: ["user"],
      enabled: true,
      email: "owner@acme.test",
    } as never);
  });
  afterEach(async () => {
    await w.stop();
  });

  const mail = () => w.alepha.inject(MemoryEmailProvider);
  const deliver = () => w.drain(["system.notifications.send"]);
  // A run that starts answers its job; none here waits behind another.
  const end = async (
    jobId: string | undefined,
    status: "done" | "failed",
    extra: Record<string, unknown> = {},
  ) => {
    const row = await w.repos.jobs.getOne({
      where: { id: { eq: jobId as string } },
    });
    await ackMachineCommand(w.alepha, row.machineId!, {
      id: row.commandId!,
      status: "running",
    });
    await endTestJob(w.alepha, row.machineId!, row.commandId!, {
      status,
      exitCode: status === "done" ? 0 : 1,
      ...extra,
    });
  };
  const run = (args: Record<string, string> = {}) =>
    w.alepha
      .inject(PromptRunService)
      .run(w.projectId, w.owner, "weekly-status", { args });

  it("emails a succeeded run's reply to its member, the caller by default, rendered and linked", async ({
    expect,
  }) => {
    const { jobId, roomId } = await run();
    const row = await w.repos.jobs.getOne({ where: { id: { eq: jobId } } });
    expect(row.args?.[0]).toMatchObject({ type: "member", value: w.owner.id });
    await end(jobId, "done", {
      result: "## The week\n\nShipped **two** quests.",
      resultTruncated: true,
    });
    await deliver();
    const sent = mail().records.filter((it) => it.to === "owner@acme.test");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.subject).toContain("Weekly status, reply");
    expect(sent[0]?.body).toContain("Prompt reply");
    expect(sent[0]?.body).toContain("lore-badge-success");
    expect(sent[0]?.body).toContain("The week Shipped two quests.");
    expect(sent[0]?.body).toContain("<strong>two</strong>");
    expect(sent[0]?.body).toContain(`/sessions/${roomId}`);
    expect(sent[0]?.body).toContain("The reply was cut");
  });

  it("renders French chrome and lang attribute when pushed in French", async ({
    expect,
  }) => {
    const promptReply = w.alepha.inject(PromptReplyMail);
    await promptReply.email.push({
      contact: "owner@acme.test",
      lang: "fr",
      variables: {
        projectTitle: "Acme",
        promptTitle: "Rapport hebdomadaire",
        html: "<p>Tout est vert.</p>",
        text: "## Bilan\n\nTout est **vert**.",
        url: "https://lore.example/acme/jobs/j1",
        lang: "fr",
        cut: false,
        missing: false,
      },
      inline: true,
    });

    const sent = mail().last;
    expect(sent?.subject).toBe("Acme: Rapport hebdomadaire, réponse");
    expect(sent?.body).toMatch(/<html\b[^>]*lang="fr"/);
    expect(sent?.body).toContain("Réponse du prompt");
    expect(sent?.body).toContain("Bilan Tout est vert.");
    expect(sent?.body).toContain("Ouvrir la tâche dans Lore");
    expect(sent?.body).toContain("Vous recevez ce message");
    expect(sent?.text).toContain("Ouvrir la tâche dans Lore:");
  });

  it("sends nothing for a failed run, and says on the job why a member who left gets nothing", async ({
    expect,
  }) => {
    const failed = await run();
    await end(failed.jobId, "failed");
    await deliver();
    expect(mail().records).toHaveLength(0);

    const project = await w.entities.projects.getOne({
      where: { id: { eq: w.projectId } },
    });
    const user = await w.entities.users.create({
      email: "gone@acme.test",
    } as never);
    const member = await createTestMember(w.alepha, project, user.id);
    const { jobId } = await run({ member: user.id });
    await w.entities.organizationMembers.deleteById(member.id);
    await end(jobId, "done", { result: "Quiet week." });
    await deliver();
    expect(mail().records).toHaveLength(0);
    const ended = await w.repos.jobs.getOne({ where: { id: { eq: jobId } } });
    expect(ended.warning).toContain("The reply was not emailed");
  });

  it("says the reply was not captured when the host returns none", async ({
    expect,
  }) => {
    const { jobId } = await run();
    await end(jobId, "done");
    await deliver();
    const [sent] = mail().records;
    expect(sent?.body).toContain("The reply was not captured");
  });

  it("emails nothing for a quiet reply, one whose last line is NOTHING_TO_REPORT, and still emails one that only names it (#Q4997)", async ({
    expect,
  }) => {
    const quiet = await run();
    await end(quiet.jobId, "done", {
      result: "Nothing merged tonight.\nNOTHING_TO_REPORT",
    });
    await deliver();
    expect(mail().records).toHaveLength(0);

    const told = await run();
    await end(told.jobId, "done", {
      result: "NOTHING_TO_REPORT was not tonight:\n\n- zod 4.1.0 -> 4.1.2",
    });
    await deliver();
    expect(mail().records).toHaveLength(1);
  });

  it("turns Lore typed references into clickable URLs when PUBLIC_URL is set (#Q5742)", async ({
    expect,
  }) => {
    Object.assign(w.alepha.env, { PUBLIC_URL: "https://lore.example" });
    const project = await w.entities.projects.getOne({
      where: { id: { eq: w.projectId } },
    });
    const { jobId } = await run();
    await end(jobId, "done", {
      result: "- [[#E242]] Fix flow (3 quests: [[#Q5726]], #Q5727)",
    });
    await deliver();
    const sent = mail().last;
    expect(sent?.body).toContain(
      `href="https://lore.example/${project.slug}/epics/242"`,
    );
    expect(sent?.body).toContain(">#E242</a>");
    expect(sent?.body).toContain(
      `href="https://lore.example/${project.slug}/quests/5726"`,
    );
    expect(sent?.body).toContain(
      `href="https://lore.example/${project.slug}/quests/5727"`,
    );
    expect(sent?.body).not.toContain("[[#E242]]");
    expect(sent?.body).not.toContain("[[#Q5726]]");
  });
});
