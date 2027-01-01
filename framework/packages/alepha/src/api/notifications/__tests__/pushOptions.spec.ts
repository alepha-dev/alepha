import { Alepha, z } from "alepha";
import { AlephaApiJobs, jobExecutionEntity } from "alepha/api/jobs";
import { AlephaEmail, MemoryEmailProvider } from "alepha/email";
import { $repository, AlephaOrmTestPostgres } from "alepha/orm";
import { AlephaSms } from "alepha/sms";
import { describe, it } from "vitest";

import {
  $notification,
  AlephaApiNotifications,
  NotificationJobs,
} from "../index.ts";

class Templates {
  readonly reminder = $notification({
    name: "push-reminder",
    category: "reminders",
    schema: z.object({ what: z.text() }),
    email: { subject: "Reminder", body: (v) => `<p>${v.what}</p>` },
  });

  readonly bothChannels = $notification({
    name: "push-both",
    category: "reminders",
    schema: z.object({ what: z.text() }),
    email: { subject: "Reminder", body: (v) => `<p>${v.what}</p>` },
    sms: { message: (v) => `${v.what}` },
  });

  readonly executions = $repository(jobExecutionEntity);
}

const boot = async () => {
  const alepha = Alepha.create()
    .with(AlephaOrmTestPostgres)
    .with(AlephaEmail)
    .with(AlephaSms)
    .with(AlephaApiJobs)
    .with(AlephaApiNotifications);

  const templates = alepha.inject(Templates);
  await alepha.start();
  const jobs = alepha.inject(NotificationJobs);
  const jobName = jobs.sendNotification.name;

  return {
    alepha,
    templates,
    jobs,
    mail: alepha.inject(MemoryEmailProvider),
    rows: async () =>
      await templates.executions.findMany({
        where: { jobName: { eq: jobName } },
      }),
  };
};

describe("queued notification compatibility", () => {
  it("sends a legacy payload carrying the removed tenant field", async ({
    expect,
  }) => {
    const { jobs, mail } = await boot();

    await jobs.sendNotification.push(
      {
        type: "email",
        template: "push-reminder",
        contact: "a@example.com",
        variables: { what: "legacy" },
        [["organization", "Id"].join("")]:
          "55555555-5555-4555-8555-555555555555",
      },
      { inline: true },
    );

    expect(mail.records).toHaveLength(1);
  });
});

describe("$notification.push accepts the job layer's scheduling options", () => {
  it("schedules a send for a future date", async ({ expect }) => {
    const { templates, rows } = await boot();

    await templates.reminder.push({
      contact: "a@example.com",
      variables: { what: "stretch" },
      scheduledAt: new Date("2099-01-01T09:00:00.000Z"),
    });

    const all = await rows();
    expect(all).toHaveLength(1);
    expect(all[0].status).toBe("scheduled");
    expect(all[0].scheduledAt).toBeTruthy();
  });

  it("schedules a send after a delay", async ({ expect }) => {
    const { templates, rows } = await boot();

    await templates.reminder.push({
      contact: "a@example.com",
      variables: { what: "stretch" },
      delay: [1, "hour"],
    });

    const all = await rows();
    expect(all[0].status).toBe("scheduled");
  });

  it("dedupes a repeated key while the first is still pending", async ({
    expect,
  }) => {
    const { templates, rows } = await boot();

    await templates.reminder.push({
      contact: "a@example.com",
      variables: { what: "stretch" },
      key: "quest-1-day-2",
      delay: [1, "hour"],
    });
    await templates.reminder.push({
      contact: "a@example.com",
      variables: { what: "stretch" },
      key: "quest-1-day-2",
      delay: [1, "hour"],
    });

    expect(await rows()).toHaveLength(1);
  });

  /**
   * Pins the REAL behaviour, which is not the one the name suggests. The job
   * layer clears `key` on both terminal states, so a key stops deduping the
   * moment the first send finishes. If this test ever fails, the fix is
   * almost certainly in the code and not here: an app that trusted `key` for
   * "one reminder per day" would double-mail a whole roster.
   */
  it("does NOT dedupe a repeated key once the first send completed", async ({
    expect,
  }) => {
    const { templates, rows } = await boot();

    await templates.reminder.push({
      contact: "a@example.com",
      variables: { what: "stretch" },
      key: "quest-1-day-2",
    });

    const deadline = Date.now() + 2000;
    let settled = await rows();
    while (settled[0]?.status !== "ok" && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
      settled = await rows();
    }
    expect(settled[0].status).toBe("ok");

    await templates.reminder.push({
      contact: "a@example.com",
      variables: { what: "stretch" },
      key: "quest-1-day-2",
    });

    expect(await rows()).toHaveLength(2);
  });
});

describe("$notification.pushMany fans out over contacts", () => {
  it("pushes one row per contact", async ({ expect }) => {
    const { templates, rows } = await boot();

    const count = await templates.reminder.pushMany({
      contacts: [
        { contact: "a@example.com", variables: { what: "one" } },
        { contact: "b@example.com", variables: { what: "two" } },
        { contact: "c@example.com", variables: { what: "three" } },
      ],
      delay: [1, "hour"],
    });

    expect(count).toBe(3);
    expect(await rows()).toHaveLength(3);
  });

  it("pushes one row per contact per channel", async ({ expect }) => {
    const { templates, rows } = await boot();

    const count = await templates.bothChannels.pushMany({
      contacts: [
        { contact: "a@example.com", variables: { what: "one" } },
        { contact: "b@example.com", variables: { what: "two" } },
      ],
      delay: [1, "hour"],
    });

    expect(count).toBe(4);
    expect(await rows()).toHaveLength(4);
  });

  it("takes each contact's language explicitly, with no request to read", async ({
    expect,
  }) => {
    const { templates, rows } = await boot();

    await templates.reminder.pushMany({
      contacts: [
        { contact: "a@example.com", variables: { what: "one" }, lang: "fr" },
        { contact: "b@example.com", variables: { what: "two" } },
      ],
      delay: [1, "hour"],
    });

    const all = await rows();
    const langs = all.map((row) => (row.payload as { lang?: string }).lang);
    expect(langs).toContain("fr");
    expect(langs).toContain(undefined);
  });

  it("writes keyed notifications in one batch, one row per key", async ({
    expect,
  }) => {
    const { alepha, templates, rows } = await boot();
    const batches: number[] = [];
    alepha.events.on("repository:create:before", ({ tableName, data }) => {
      if (tableName === "job_executions") {
        batches.push((data as unknown[]).length);
      }
    });
    const push = (people: string[]) =>
      templates.bothChannels.pushMany({
        contacts: people.map((contact) => ({
          contact,
          variables: { what: "one" },
        })),
        key: (contact) => `welcome:${contact}`,
        delay: [1, "hour"],
      });

    await push(["a@example.com", "b@example.com", "b@example.com"]);
    await push(["b@example.com", "c@example.com"]);

    // Two channels a contact: a and b, then c alone.
    expect(batches).toEqual([4, 2]);
    expect(await rows()).toHaveLength(6);
  });

  it("does nothing for an empty contact list", async ({ expect }) => {
    const { templates, rows } = await boot();

    expect(await templates.reminder.pushMany({ contacts: [] })).toBe(0);
    expect(await rows()).toHaveLength(0);
  });
});
