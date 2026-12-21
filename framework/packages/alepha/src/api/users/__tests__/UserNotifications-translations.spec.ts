import { Alepha } from "alepha";
import { AlephaApiJobs } from "alepha/api/jobs";
import {
  NotificationPrimitive,
  AlephaApiNotifications,
  NotificationSenderService,
} from "alepha/api/notifications";
import { AlephaEmail } from "alepha/email";
import { AlephaOrmTestPostgres } from "alepha/orm";
import { AlephaSms } from "alepha/sms";
import { describe, it } from "vitest";

import { UserNotifications } from "../index.ts";

/**
 * Every account message reaches a French, Arabic or Dutch reader in their
 * language: a message added without its translations would fall back to
 * English, and this spec names it.
 */
const variables = {
  email: "reader@example.com",
  code: "123456",
  expiresInMinutes: 10,
  lockoutMinutes: 15,
  change: "added",
  passkeyName: "Laptop",
  verifyUrl: "https://example.com/verify?token=abc",
  phoneNumber: "+33600000000",
  appName: "CMMS",
};

describe("UserNotifications translations", () => {
  it("renders every account message in fr, ar and nl", async ({ expect }) => {
    const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } })
      .with(AlephaOrmTestPostgres)
      .with(AlephaEmail)
      .with(AlephaSms)
      .with(AlephaApiJobs)
      .with(AlephaApiNotifications);
    const notifications = alepha.inject(UserNotifications);
    await alepha.start();
    const sender = alepha.inject(NotificationSenderService);

    const templates = Object.values(notifications).filter(
      (it) => it instanceof NotificationPrimitive,
    );
    expect(templates.length).toBeGreaterThan(8);

    for (const template of templates) {
      const type = "email" in template.options ? "email" : "sms";
      const render = (lang?: string) =>
        sender.render({
          type,
          template: template.name,
          contact: type === "email" ? variables.email : variables.phoneNumber,
          variables,
          lang,
        });
      const english = await render();
      for (const lang of ["fr", "ar", "nl"]) {
        const translated = await render(lang);
        expect(translated.body, `${template.name} in ${lang}`).not.toBe(
          english.body,
        );
        if (type === "email") {
          expect(translated.subject, `${template.name} in ${lang}`).not.toBe(
            english.subject,
          );
        }
      }
      if (type === "email") {
        expect((await render("ar")).body).toContain('dir="rtl"');
      }
    }

    await alepha.stop();
  });
});
