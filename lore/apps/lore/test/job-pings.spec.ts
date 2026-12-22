import { chatMessages, chatRooms } from "@lore/chat/api";
import { HostJobService, MemberFeed } from "@lore/core/api";
import { createPresetRanks, createTestMember } from "@lore/core/testing";
import { ackMachineCommand, endTestJob } from "@lore/core/testing/machines";
import {
  JobPingController,
  JobPingNotifications,
  PromptController,
} from "@lore/prompts/api";
import {
  MemoryPushProvider,
  NotificationDeviceService,
} from "alepha/api/notifications";
import { MemoryEmailProvider } from "alepha/email";
import { RepositoryProvider } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

type Outcome = Parameters<typeof endTestJob>[3];

/**
 * "Notify me when it's done" (#Q5897): a member told once of one agent job's
 * end, whatever its outcome, at the end of its chain, then never again.
 */
describe("job pings", () => {
  let w: AutomationWorld;

  beforeEach(async () => {
    w = await automationWorld();
    await w.entities.users.updateById(w.owner.id, {
      email: "owner@acme.test",
    } as never);
  });

  afterEach(async () => {
    await w.stop();
  });

  const pings = () => w.alepha.inject(JobPingController);
  const run = async (name = "security-check") =>
    (
      await w.alepha
        .inject(PromptController)
        .runPrompt.run(
          { params: { projectId: w.projectId, name }, body: {} },
          { user: w.owner },
        )
    ).jobId as string;
  const jobOf = (id: string) =>
    w.repos.jobs.getOne({ where: { id: { eq: id } } });
  const ask = (
    jobId: string,
    body: {
      channels: Array<"inapp" | "email" | "push">;
      projectChannelIds?: string[];
    } = { channels: ["inapp"] },
    user: UserAccountToken = w.owner,
  ) =>
    pings().setJobPing.fetch(
      { params: { projectId: w.projectId, jobId }, body },
      { user },
    );
  const mine = async (user: UserAccountToken = w.owner) =>
    (
      await pings().listJobPings.fetch(
        { params: { projectId: w.projectId } },
        { user },
      )
    ).data.items;
  const end = async (jobId: string, outcome: Outcome) => {
    const row = await jobOf(jobId);
    await ackMachineCommand(w.alepha, row.machineId!, {
      id: row.commandId!,
      status: "running",
    });
    await endTestJob(w.alepha, row.machineId!, row.commandId!, outcome);
  };
  const deliver = () =>
    w.drain([
      "prompts.context-continue",
      "prompts.dequeue",
      "project-events.deliver",
      "system.notifications.send",
    ]);
  const inbox = (userId = w.owner.id) =>
    w.repos.inbox.findMany({
      where: {
        userId: { eq: userId },
        template: { eq: JobPingNotifications.INBOX },
      },
    });
  const member = async (rank: string) => {
    const project = await w.entities.projects.getOne({
      where: { id: { eq: w.projectId } },
    });
    await createPresetRanks(w.alepha, w.projectId);
    const user = await w.entities.users.create({
      email: `${rank}@acme.test`,
      roles: ["user"],
    });
    await createTestMember(w.alepha, project, user.id, { rank });
    return { id: user.id, roles: ["user"] } as UserAccountToken;
  };

  it("tells the member once, with a chime, on success, failure and a timeout, then removes itself", async ({
    expect,
  }) => {
    const frames: Array<Record<string, unknown>> = [];
    const feed = w.alepha.inject(MemberFeed);
    const emit = feed.emit.bind(feed);
    feed.emit = async (userIds, frame) => {
      frames.push(frame.data as Record<string, unknown>);
      await emit(userIds, frame);
    };

    const outcomes: Outcome[] = [
      { status: "done", exitCode: 0 },
      { status: "failed", exitCode: 1, reason: "the agent exited" },
      { status: "timed_out", reason: "timed out" },
    ];
    for (const [index, outcome] of outcomes.entries()) {
      const jobId = await run();
      await ask(jobId);
      expect(await mine()).toEqual([
        { jobId, channels: ["inapp"], projectChannelIds: [] },
      ]);
      await end(jobId, outcome);
      await deliver();
      expect(await inbox(), outcome.status).toHaveLength(index + 1);
      expect(await w.repos.jobPings.count()).toBe(0);
      // Delivered again: nothing left to tell.
      await deliver();
      expect(await inbox()).toHaveLength(index + 1);
    }
    const rung = frames.filter((it) => it?.chime === true);
    expect(rung.map((it) => it.template)).toEqual(
      outcomes.map(() => JobPingNotifications.INBOX),
    );

    // The next job of the same prompt was not asked about.
    const other = await run();
    await end(other, { status: "done", exitCode: 0 });
    await deliver();
    expect(await inbox()).toHaveLength(outcomes.length);
  });

  it("tells of a cancelled job, by email when asked, and shows nowhere among the subscriptions", async ({
    expect,
  }) => {
    const jobId = await run();
    await ask(jobId, { channels: ["email"] });
    expect(await w.repos.subscriptions.count()).toBe(0);
    await w.alepha.inject(HostJobService).cancel(jobId, w.owner.id);
    const row = await jobOf(jobId);
    if (row.status !== "cancelled") {
      await end(jobId, { status: "cancelled", reason: "cancelled" });
    }
    await deliver();
    expect((await jobOf(jobId)).status).toBe("cancelled");
    expect(await inbox()).toHaveLength(0);
    const sent = w.alepha
      .inject(MemoryEmailProvider)
      .records.filter((it) => it.to === "owner@acme.test");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toContain("You asked to be notified");
  });

  it("tells the member's phone when asked (#Q5944)", async ({ expect }) => {
    await w.alepha
      .inject(NotificationDeviceService)
      .register(w.owner.id, { token: "phone", platform: "ios" });
    const jobId = await run();
    await ask(jobId, { channels: ["push"] });
    await end(jobId, { status: "done", exitCode: 0 });
    await deliver();
    expect(await inbox()).toHaveLength(0);
    const { records } = w.alepha.inject(MemoryPushProvider);
    expect(records.map((it) => it.token)).toEqual(["phone"]);
    // Kept out of the inbox, it is not one more unread on the icon (#Q6157).
    expect(records[0]?.badge).toBe(0);
    expect(await w.repos.jobPings.count()).toBe(0);
  });

  it("follows a job continued automatically, and pings at the end of its chain only", async ({
    expect,
  }) => {
    const first = await run();
    await w.repos.logs.create({
      jobId: first,
      stream: "stdout",
      offset: 0,
      data: `${JSON.stringify({ type: "system", subtype: "init", model: "claude-sonnet-4-6", cwd: "/w" })}\n`,
    });
    await ask(first);
    // Bay restarted under it: continued once, in its session.
    await end(first, {
      status: "failed",
      step: "lost",
      reason: "lost: bay restarted while this job ran",
    });
    await deliver();
    const next = (await w.repos.jobs.findMany({})).find(
      (it) => it.cause?.parentJobId === first,
    );
    expect(next).toBeDefined();
    expect(await inbox()).toHaveLength(0);
    // Listed on the attempt in flight, where the popover shows it.
    expect((await mine()).map((it) => it.jobId)).toEqual([next!.id]);
    // Asked again there: the same ping changes, never a second one.
    await ask(next!.id, { channels: ["inapp", "email"] });
    expect(await w.repos.jobPings.count()).toBe(1);

    await end(next!.id, { status: "done", exitCode: 0 });
    await deliver();
    expect(await inbox()).toHaveLength(1);
    expect(await w.repos.jobPings.count()).toBe(0);
  });

  it("removes the ping when nothing is picked, and refuses a job that ended", async ({
    expect,
  }) => {
    const jobId = await run();
    await ask(jobId);
    const cleared = await ask(jobId, { channels: [] });
    expect(cleared.data.items).toEqual([]);
    await end(jobId, { status: "done", exitCode: 0 });
    await deliver();
    expect(await inbox()).toHaveLength(0);
    await expect(ask(jobId)).rejects.toThrow(/already ended/);
    expect(await w.repos.jobPings.count()).toBe(0);
  });

  it("posts to a project channel once for a manager, and refuses one to a member who does not manage notifications", async ({
    expect,
  }) => {
    const provider = w.alepha.inject(RepositoryProvider);
    const room = await provider.getRepository(chatRooms).create({
      projectId: w.projectId,
      name: "builds",
      private: false,
      createdBy: w.owner.id,
    });
    const channel = await w.repos.channels.create({
      id: "chat-builds",
      projectId: w.projectId,
      kind: "chat",
      name: "builds",
      url: "",
      roomId: room.id,
      createdBy: w.owner.id,
    });
    const other = await member("member");
    const jobId = await run();
    await expect(
      ask(jobId, { channels: [], projectChannelIds: [channel.id] }, other),
    ).rejects.toThrow(/subscription:manage/);
    await expect(
      ask(jobId, { channels: [], projectChannelIds: ["chat-elsewhere"] }),
    ).rejects.toThrow(/No such channel/);

    await ask(jobId, { channels: ["inapp"], projectChannelIds: [channel.id] });
    await ask(jobId, { channels: ["inapp"] }, other);
    // Each sees their own ping only.
    expect((await mine(other))[0]?.projectChannelIds).toEqual([]);
    await end(jobId, { status: "done", exitCode: 0 });
    await deliver();
    expect(await inbox()).toHaveLength(1);
    expect(await inbox(other.id)).toHaveLength(1);
    const posted = await provider.getRepository(chatMessages).findMany({
      where: { roomId: { eq: room.id } },
    });
    expect(posted).toHaveLength(1);
  });

  it("says nothing to a member who left before the job ended", async ({
    expect,
  }) => {
    const other = await member("member");
    const jobId = await run();
    await ask(jobId, { channels: ["inapp", "email"] }, other);
    const [row] = await w.entities.organizationMembers.findMany({
      where: { userId: { eq: other.id } },
    });
    await w.entities.organizationMembers.deleteById(row!.id);
    await end(jobId, { status: "done", exitCode: 0 });
    await deliver();
    expect(await inbox(other.id)).toHaveLength(0);
    expect(await w.repos.jobPings.count()).toBe(0);
  });
});
