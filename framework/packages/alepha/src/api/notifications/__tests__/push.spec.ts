import { $inject, Alepha, z } from "alepha";
import { AlephaApiJobs } from "alepha/api/jobs";
import { AlephaEmail, MemoryEmailProvider } from "alepha/email";
import { AlephaOrmTestPostgres } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { AlephaSms } from "alepha/sms";
import { describe, expect, it } from "vitest";

import {
  $notification,
  AlephaApiNotifications,
  FcmPushProvider,
  MemoryPushProvider,
  NotificationDeliveryService,
  NotificationDeviceController,
  NotificationDeviceService,
  NotificationInboxRecipientProvider,
  NotificationInboxService,
  PushProvider,
  PushTokenInvalidError,
} from "../index.ts";

const PLAYER_EMAIL = "player@example.com";
const PLAYER_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "22222222-2222-4222-8222-222222222222";

const playerToken: UserAccountToken = {
  id: PLAYER_ID,
  name: "Player",
  realm: "app",
  roles: ["user"],
};

const otherToken: UserAccountToken = {
  id: OTHER_ID,
  name: "Other",
  realm: "app",
  roles: ["user"],
};

class TestRecipients extends NotificationInboxRecipientProvider {
  public override async resolve(contact: string) {
    if (contact === PLAYER_EMAIL) return { userId: PLAYER_ID };
    return null;
  }
}

class PushTemplates {
  readonly bookingReminder = $notification({
    name: "push-booking-reminder",
    category: "booking-reminders",
    schema: z.object({ court: z.text(), slug: z.text() }),
    email: {
      subject: (v) => `Rappel ${v.court}`,
      body: (v) => `<p>Terrain ${v.court}</p>`,
    },
    push: {
      title: (v) => `Rappel : ${v.court}`,
      body: () => "Votre partie commence dans 2h",
      href: (v) => `/c/${v.slug}/agenda`,
      data: (v) => ({ tenantSlug: v.slug }),
    },
  });
  readonly inbox = $inject(NotificationInboxService);
  readonly filed = $notification({
    name: "filed",
    category: "booking-reminders",
    schema: z.object({ scope: z.text() }),
    inbox: { title: "Filed", href: "/", scope: (v) => v.scope },
  });
  readonly counted = $notification({
    name: "counted",
    category: "booking-reminders",
    schema: z.object({}),
    push: {
      title: "Counted",
      badge: (_, { userId }) => this.inbox.countUnread(userId),
    },
  });
}

async function createApp() {
  const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } })
    .with(AlephaOrmTestPostgres)
    .with(AlephaApiJobs)
    .with(AlephaEmail)
    .with(AlephaSms)
    .with({
      provide: NotificationInboxRecipientProvider,
      use: TestRecipients,
    })
    .with(AlephaApiNotifications)
    .with(PushTemplates);

  await alepha.start();
  return alepha;
}

describe("NotificationPushChannel & NotificationDeviceController", () => {
  it("registers, reassigns, lists, and unregisters devices scoped to the caller", async () => {
    const alepha = await createApp();
    const ctrl = alepha.inject(NotificationDeviceController);
    const service = alepha.inject(NotificationDeviceService);

    const registered = await ctrl.registerNotificationDevice.run(
      {
        body: {
          token: "fcm-token-abc:123",
          platform: "ios",
          deviceId: "iphone-17",
          appVersion: "1.0.0",
        },
      },
      { user: playerToken },
    );

    expect(registered.platform).toBe("ios");
    expect(registered.deviceId).toBe("iphone-17");

    // Raw token is never leaked in list responses
    const list = await ctrl.listNotificationDevices.run(
      {},
      { user: playerToken },
    );
    expect(list).toHaveLength(1);
    expect((list[0] as Record<string, unknown>).token).toBeUndefined();

    // Another user cannot unregister player's token
    await ctrl.unregisterNotificationDevice.run(
      { body: { token: "fcm-token-abc:123" } },
      { user: otherToken },
    );
    expect(await service.listForUser(PLAYER_ID)).toHaveLength(1);

    // Same device signing into another account reassigns ownership
    await ctrl.registerNotificationDevice.run(
      { body: { token: "fcm-token-abc:123", platform: "ios" } },
      { user: otherToken },
    );
    expect(await service.listForUser(PLAYER_ID)).toHaveLength(0);
    expect(await service.listForUser(OTHER_ID)).toHaveLength(1);

    // Owner unregisters cleanly
    await ctrl.unregisterNotificationDevice.run(
      { body: { token: "fcm-token-abc:123" } },
      { user: otherToken },
    );
    expect(await service.listForUser(OTHER_ID)).toHaveLength(0);

    await alepha.stop();
  });

  it("gives a badge its recipient, so it can be their unread count", async () => {
    const alepha = await createApp();
    const templates = alepha.inject(PushTemplates);
    const push = alepha.inject(MemoryPushProvider);
    await alepha
      .inject(NotificationDeviceService)
      .register(PLAYER_ID, { token: "phone", platform: "ios" });
    for (const scope of ["a", "b"]) {
      await templates.filed.push({
        contact: PLAYER_EMAIL,
        variables: { scope },
        inline: true,
      });
    }
    await templates.counted.push({
      contact: PLAYER_EMAIL,
      variables: {},
      inline: true,
    });
    expect(push.records.map((it) => it.badge)).toEqual([2]);
    const { inbox } = templates;
    expect(await inbox.countUnread(PLAYER_ID, { scope: "a" })).toBe(1);
    expect(
      await inbox.countUnread(PLAYER_ID, { before: "2020-01-01T00:00:00Z" }),
    ).toBe(0);
    expect(await inbox.countUnread(OTHER_ID)).toBe(0);

    await alepha.stop();
  });

  it("skips with no-push-devices when user has no registered devices", async () => {
    const alepha = await createApp();
    const templates = alepha.inject(PushTemplates);
    const push = alepha.inject(PushProvider) as MemoryPushProvider;
    const deliveries = alepha.inject(NotificationDeliveryService);

    await templates.bookingReminder.push({
      contact: PLAYER_EMAIL,
      variables: { court: "Padel 1", slug: "sandbox" },
      inline: true,
    });

    expect(push.records).toHaveLength(0);
    const receipts = await deliveries.list({});
    const pushReceipt = receipts.find((r) => r.channel === "push");
    expect(pushReceipt?.status).toBe("skipped");
    expect(pushReceipt?.skipReason).toBe("unavailable");

    await alepha.stop();
  });

  it("delivers push to all user devices, fans out alongside email, and prunes stale tokens", async () => {
    const alepha = await createApp();
    const templates = alepha.inject(PushTemplates);
    const devices = alepha.inject(NotificationDeviceService);
    const push = alepha.inject(PushProvider) as MemoryPushProvider;
    const email = alepha.inject(MemoryEmailProvider);

    await devices.register(PLAYER_ID, {
      token: "valid-ios-token",
      platform: "ios",
    });
    await devices.register(PLAYER_ID, {
      token: "dead-android-token",
      platform: "android",
    });
    push.invalidTokens.add("dead-android-token");

    await templates.bookingReminder.push({
      contact: PLAYER_EMAIL,
      variables: { court: "Padel 2", slug: "sandbox" },
      inline: true,
    });

    // Email went out as well
    expect(email.records).toHaveLength(1);

    // Valid device received push
    expect(push.records).toHaveLength(1);
    expect(push.records[0]).toMatchObject({
      token: "valid-ios-token",
      platform: "ios",
      title: "Rappel : Padel 2",
      body: "Votre partie commence dans 2h",
      href: "/c/sandbox/agenda",
      data: { tenantSlug: "sandbox" },
    });

    // Dead token was automatically pruned while valid token remains
    const remaining = await devices.listForUser(PLAYER_ID);
    expect(remaining.map((d) => d.token)).toEqual(["valid-ios-token"]);

    await alepha.stop();
  });
});

describe("FcmPushProvider", () => {
  async function generateTestPem(): Promise<string> {
    const pair = await globalThis.crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["sign", "verify"],
    );
    const pkcs8 = await globalThis.crypto.subtle.exportKey(
      "pkcs8",
      pair.privateKey,
    );
    const b64 = Buffer.from(pkcs8).toString("base64");
    return `-----BEGIN PRIVATE KEY-----\n${b64}\n-----END PRIVATE KEY-----`;
  }

  it("signs an RS256 JWT, caches OAuth2 token, sends FCM HTTP v1 payload, and maps UNREGISTERED", async () => {
    const privateKey = await generateTestPem();
    const calls: Array<{ url: string; body?: string; auth?: string }> = [];
    let fcmReply: { status: number; json: unknown } = {
      status: 200,
      json: { name: "projects/test-proj/messages/123" },
    };

    class TestFcmPushProvider extends FcmPushProvider {
      protected override async fetchFn(
        input: string,
        init?: RequestInit,
      ): Promise<Response> {
        const headers = new Headers(init?.headers);
        calls.push({
          url: input,
          body: typeof init?.body === "string" ? init.body : undefined,
          auth: headers.get("authorization") ?? undefined,
        });
        if (input.includes("oauth2.googleapis.com")) {
          return new Response(
            JSON.stringify({ access_token: "ya29.test", expires_in: 3600 }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify(fcmReply.json), {
          status: fcmReply.status,
        });
      }
    }

    const alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        FCM_SERVICE_ACCOUNT_JSON: JSON.stringify({
          project_id: "test-proj",
          client_email: "fcm@test-proj.iam.gserviceaccount.com",
          private_key: privateKey,
        }),
      },
    }).with(TestFcmPushProvider);
    await alepha.start();

    const fcm = alepha.inject(TestFcmPushProvider);
    expect(fcm.isConfigured()).toBe(true);

    // First send exchanges JWT for OAuth2 token + calls FCM v1
    const r1 = await fcm.send({
      token: "device-tok-1",
      title: "Hello",
      body: "World",
      href: "/c/sandbox/agenda",
      data: { tenantSlug: "sandbox" },
    });
    expect(r1.messageId).toBe("projects/test-proj/messages/123");
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url).toContain("oauth2.googleapis.com/token");
    expect(calls[1]!.url).toBe(
      "https://fcm.googleapis.com/v1/projects/test-proj/messages:send",
    );
    expect(calls[1]!.auth).toBe("Bearer ya29.test");

    const sentPayload = JSON.parse(calls[1]!.body!);
    expect(sentPayload.message.token).toBe("device-tok-1");
    expect(sentPayload.message.notification).toEqual({
      title: "Hello",
      body: "World",
    });
    expect(sentPayload.message.data).toEqual({
      tenantSlug: "sandbox",
      href: "/c/sandbox/agenda",
    });

    // Second send reuses cached OAuth2 token (no extra OAuth2 call)
    await fcm.send({ token: "device-tok-2", title: "Second" });
    expect(calls).toHaveLength(3);

    // UNREGISTERED maps to PushTokenInvalidError
    fcmReply = {
      status: 404,
      json: {
        error: {
          code: 404,
          status: "NOT_FOUND",
          message: "Requested entity was not found.",
          details: [{ errorCode: "UNREGISTERED" }],
        },
      },
    };
    await expect(
      fcm.send({ token: "gone-token", title: "Ping" }),
    ).rejects.toThrow(PushTokenInvalidError);

    await alepha.stop();
  });
});
