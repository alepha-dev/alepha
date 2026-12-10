import { Alepha } from "alepha";
import { AlephaCache } from "alepha/cache";
import { AlephaEmail, MemoryEmailProvider } from "alepha/email";
import { AlephaScheduler, CronProvider } from "alepha/scheduler";
import { afterEach, beforeEach, describe, it } from "vitest";

import { UptimeWatch } from "../src/UptimeWatch.ts";

/**
 * The watch with its probe answered by script, one answer per tick.
 */
class ScriptedWatch extends UptimeWatch {
  public answers: Array<string | undefined> = [];

  override async probe(): Promise<string | undefined> {
    return this.answers.shift();
  }
}

describe("UptimeWatch", () => {
  let alepha: Alepha;
  let watch: ScriptedWatch;
  let mails: MemoryEmailProvider;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: {
        UPTIME_URLS: "https://lore.example.app/version",
        UPTIME_EMAILS: "ops@example.app, oncall@example.app",
      },
    });
    alepha.with(AlephaCache);
    alepha.with(AlephaScheduler);
    alepha.with(AlephaEmail);
    alepha.with({ provide: UptimeWatch, use: ScriptedWatch });
    await alepha.start();
    watch = alepha.inject(UptimeWatch) as ScriptedWatch;
    mails = alepha.inject(MemoryEmailProvider);
  });

  afterEach(async () => {
    await alepha.stop();
  });

  it("runs every minute, as a Cron Trigger", ({ expect }) => {
    expect(
      alepha
        .inject(CronProvider)
        .getCronJobs()
        .map((job) => [job.name, job.expression]),
    ).toContainEqual(["uptime.watch", "* * * * *"]);
  });

  it("mails once after two failures in a row, and once when it answers again", async ({
    expect,
  }) => {
    watch.answers = ["HTTP 530", "timeout", "HTTP 502", undefined, undefined];

    await watch.tick();
    expect(mails.records).toHaveLength(0);

    await watch.tick();
    // One record per recipient, one message.
    expect(mails.records.map((mail) => [mail.to, mail.subject])).toEqual([
      ["ops@example.app", "DOWN: https://lore.example.app/version"],
      ["oncall@example.app", "DOWN: https://lore.example.app/version"],
    ]);
    expect(mails.records[0]?.body).toContain("timeout");

    await watch.tick();
    expect(mails.records).toHaveLength(2);

    await watch.tick();
    await watch.tick();
    expect(
      mails.records
        .filter((mail) => mail.to === "ops@example.app")
        .map((mail) => mail.subject),
    ).toEqual([
      "DOWN: https://lore.example.app/version",
      "UP: https://lore.example.app/version",
    ]);
  });

  it("does not mail a single failure", async ({ expect }) => {
    watch.answers = ["HTTP 503", undefined, "HTTP 503", undefined];
    for (let i = 0; i < 4; i++) await watch.tick();
    expect(mails.records).toHaveLength(0);
  });
});
