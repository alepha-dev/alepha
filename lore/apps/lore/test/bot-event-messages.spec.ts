import { DiscordTransport, MemoryDiscordTransport } from "@alepha/discord";
import { chatMessages, chatRooms } from "@lore/chat/api";
import {
  LoreInboxRecipientProvider,
  ProjectChannelController,
  ProjectChannelService,
  ProjectEventDelivery,
  SubscriptionController,
  projectEvents,
} from "@lore/core/api";
import {
  createPresetRanks,
  createTestBot,
  type TestBot,
} from "@lore/core/testing";
import { FeedbackController } from "@lore/plan/api";
import { Alepha } from "alepha";
import {
  JobProvider,
  JobQueueProvider,
  jobExecutionEntity,
} from "alepha/api/jobs";
import {
  NotificationInboxRecipientProvider,
  notificationInboxEntity,
} from "alepha/api/notifications";
import { MemoryWebhookTransport, WebhookTransport } from "alepha/api/webhooks";
import { MemoryEmailProvider } from "alepha/email";
import { $repository } from "alepha/orm";
import { CronProvider } from "alepha/scheduler";
import type { UserAccountToken } from "alepha/security";
import { afterEach, beforeEach, describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";
import {
  createTestProject,
  TestEntityRepositories,
} from "./fixtures/entities.ts";
import { ManualCronProvider } from "./fixtures/ManualCronProvider.ts";

class QuietQueue extends JobQueueProvider {
  public override async dispatch() {}
  public override async dispatchMany() {}
}

class Rows extends TestEntityRepositories {
  jobs = $repository(jobExecutionEntity);
  inbox = $repository(notificationInboxEntity);
  events = $repository(projectEvents);
  rooms = $repository(chatRooms);
  messages = $repository(chatMessages);
}

/**
 * A message about what a bot did says so (#Q5918), on every channel, once:
 * the delivery adds it, no event of the catalog does.
 */
describe("A bot's act in a notification", () => {
  let alepha: Alepha;
  let rows: Rows;
  let project: Awaited<ReturnType<typeof createTestProject>>;
  let owner: UserAccountToken;
  let triager: TestBot;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: {
        DATABASE_URL: ":memory:",
        SERVER_PORT: 0,
        LOG_LEVEL: "silent",
        APP_SECRET: "a-spec-secret-that-is-not-the-default-one",
      },
    })
      .with({ provide: CronProvider, use: ManualCronProvider })
      .with({ provide: JobQueueProvider, use: QuietQueue })
      .with({ provide: DiscordTransport, use: MemoryDiscordTransport })
      .with({ provide: WebhookTransport, use: MemoryWebhookTransport })
      .with({
        provide: NotificationInboxRecipientProvider,
        use: LoreInboxRecipientProvider,
      });
    bootLore(alepha);
    rows = alepha.inject(Rows);
    await alepha.start();
    project = await createTestProject(alepha, {
      capabilities: [
        { key: "plan", options: { feedback: true } },
        { key: "chat", options: {} },
      ],
    });
    await createPresetRanks(alepha, project.id);
    await rows.users.updateById(project.createdBy, {
      roles: ["user"],
      email: "owner@example.test",
    });
    owner = { id: project.createdBy, roles: ["user"] };
    triager = await createTestBot(alepha, {
      projectId: project.id,
      userId: project.createdBy,
      bot: "triager",
    });
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const subscribe = (
    body: { channels: ("inapp" | "email")[]; notMine?: boolean } | string,
  ) =>
    alepha.inject(SubscriptionController).setSubscription.fetch(
      {
        params: { projectId: project.id },
        body: {
          event: "feedback.created",
          ...(typeof body === "string" ? { channelId: body } : body),
        },
      },
      { user: owner },
    );

  const submit = () =>
    alepha.inject(FeedbackController).submitFeedback.fetch(
      {
        params: { projectId: project.id },
        body: { title: "Broken", description: "Steps" },
      },
      { user: owner },
    );

  const drain = async () => {
    const jobs = alepha.inject(JobProvider);
    for (const name of [
      ProjectEventDelivery.JOB,
      "system.notifications.send",
      "system.webhooks.deliver",
    ])
      for (const job of await rows.jobs.findMany({
        where: { jobName: name, status: "pending" },
      }))
        await jobs.processExecution(job.jobName, job.id);
  };

  const byBot = () =>
    triager.run(() =>
      alepha.inject(FeedbackController).submitFeedback({
        params: { projectId: project.id },
        body: { title: "Broken", description: "Steps" },
      }),
    );

  it("keeps the bot on the event, and nothing on a member's", async ({
    expect,
  }) => {
    await byBot();
    await submit();
    const events = await rows.events.findMany({
      where: { projectId: project.id, name: "feedback.created" },
    });
    expect(events).toHaveLength(2);
    const signed = events.filter((it) => it.bot);
    expect(signed.map((it) => it.bot)).toEqual([
      { handle: "triager", jobId: triager.jobId },
    ]);
    expect(signed[0].actorId).toBe(owner.id);
  });

  it("says who it was in the inbox and the email, and leaves a member's message alone", async ({
    expect,
  }) => {
    await subscribe({ channels: ["inapp", "email"] });
    await submit();
    await drain();
    const [plain] = await rows.inbox.findMany({ where: { userId: owner.id } });
    expect(plain.body).not.toContain("By ");

    await rows.inbox.deleteMany({ userId: owner.id });
    const emails = alepha.inject(MemoryEmailProvider);
    emails.records = [];
    await byBot();
    await drain();
    const [signed] = await rows.inbox.findMany({ where: { userId: owner.id } });
    expect(signed.body).toMatch(/By Triager\.$/);
    expect(signed.body?.match(/By Triager\./g)).toHaveLength(1);
    expect(emails.records).toHaveLength(1);
    expect(emails.records[0].body).toContain("By Triager.");
  });

  it("says it in a Discord channel, a chat room and a webhook's payload", async ({
    expect,
  }) => {
    const discord = await alepha
      .inject(ProjectChannelService)
      .add(project.id, owner, {
        name: "alerts",
        url: "https://discord.com/api/webhooks/1234567890/abcDEF-ghi_JKL",
      });
    const channels = alepha.inject(ProjectChannelController);
    const room = await rows.rooms.create({
      projectId: project.id,
      name: "ops",
      private: false,
      createdBy: owner.id,
    });
    const params = { projectId: project.id };
    const chat = await channels.createProjectChannel.fetch(
      { params, body: { kind: "chat", roomId: room.id } },
      { user: owner },
    );
    const webhook = await channels.createProjectChannel.fetch(
      {
        params,
        body: {
          kind: "webhook",
          name: "ci",
          url: "https://hooks.example.test/lore",
        },
      },
      { user: owner },
    );
    for (const id of [discord.id, chat.data.id, webhook.data.id])
      await subscribe(id);
    const posts = alepha.inject(MemoryDiscordTransport);
    posts.clear();

    await byBot();
    await drain();

    expect(JSON.stringify(posts.posts[0].payload)).toContain("By Triager.");
    const [message] = await rows.messages.findMany({
      where: { roomId: room.id },
    });
    expect(message.body).toContain("By Triager.");
    const calls = alepha.inject(MemoryWebhookTransport).requests;
    expect(JSON.parse(calls[0].body).data.bot).toEqual({
      name: "Triager",
      handle: "triager",
    });

    await submit();
    await drain();
    expect(JSON.stringify(posts.posts[1].payload)).not.toContain("By Triager");
    expect(JSON.parse(calls[1].body).data).not.toHaveProperty("bot");
  });

  it("still skips, with notMine, what the member's own bot did", async ({
    expect,
  }) => {
    await subscribe({ channels: ["inapp"], notMine: true });
    await byBot();
    await drain();
    expect(await rows.inbox.count({ userId: owner.id })).toBe(0);
  });
});
