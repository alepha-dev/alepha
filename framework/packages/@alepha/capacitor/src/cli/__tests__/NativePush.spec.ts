import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Alepha } from "alepha";
import { FileSystemProvider, MemoryFileSystemProvider } from "alepha/system";
import { describe, expect, it } from "vitest";

import { NativePush } from "../services/NativePush.ts";

describe("NativePush", () => {
  it("copies Firebase configs and patches iOS Info.plist, App.entitlements, and AppDelegate.swift", async () => {
    const dir = await mkdtemp(join(tmpdir(), "alepha-cap-push-"));
    try {
      const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } });
      const fs = alepha.inject(FileSystemProvider);
      const nativePush = alepha.inject(NativePush);

      await fs.writeFile(
        join(dir, "google-services.json"),
        '{"project_info":{"project_id":"demo"}}',
      );
      await fs.writeFile(
        join(dir, "GoogleService-Info.plist"),
        "<plist><dict><key>PROJECT_ID</key><string>demo</string></dict></plist>",
      );
      await fs.mkdir(join(dir, "android", "app"), { recursive: true });
      await fs.mkdir(join(dir, "ios", "App", "App"), { recursive: true });
      await fs.writeFile(
        join(dir, "ios", "App", "App", "Info.plist"),
        `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
\t<key>CFBundleName</key>
\t<string>App</string>
</dict>
</plist>
`,
      );
      await fs.writeFile(
        join(dir, "ios", "App", "App", "AppDelegate.swift"),
        `import UIKit
import Capacitor

class AppDelegate: NSObject, UIApplicationDelegate {
}
`,
      );

      await nativePush.sync(
        dir,
        {
          appId: "club.alepha.app",
          appName: "Alepha Club",
          scheme: "alephaclub",
          push: {},
        },
        ["android", "ios"],
      );

      expect(
        await fs.readTextFile(
          join(dir, "android", "app", "google-services.json"),
        ),
      ).toContain("demo");
      expect(
        await fs.readTextFile(
          join(dir, "ios", "App", "App", "GoogleService-Info.plist"),
        ),
      ).toContain("PROJECT_ID");

      const infoPlist = await fs.readTextFile(
        join(dir, "ios", "App", "App", "Info.plist"),
      );
      expect(infoPlist).toContain("UIBackgroundModes");
      expect(infoPlist).toContain("remote-notification");

      const entitlements = await fs.readTextFile(
        join(dir, "ios", "App", "App", "App.entitlements"),
      );
      expect(entitlements).toContain("aps-environment");

      const appDelegate = await fs.readTextFile(
        join(dir, "ios", "App", "App", "AppDelegate.swift"),
      );
      expect(appDelegate).toContain(
        "didRegisterForRemoteNotificationsWithDeviceToken",
      );
      expect(appDelegate).toContain(
        "capacitorDidRegisterForRemoteNotifications",
      );

      // Idempotent on second sync
      await nativePush.sync(
        dir,
        {
          appId: "club.alepha.app",
          appName: "Alepha Club",
          scheme: "alephaclub",
          push: {},
        },
        ["android", "ios"],
      );
      const appDelegate2 = await fs.readTextFile(
        join(dir, "ios", "App", "App", "AppDelegate.swift"),
      );
      expect(appDelegate2).toBe(appDelegate);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  describe("the tap that starts an iOS app", () => {
    const path = "/app/ios/App/App/AppDelegate.swift";
    const template = `import UIKit
import Capacitor

class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        return true
    }
}
`;
    const sync = async (swift: string) => {
      const alepha = Alepha.create({ env: { LOG_LEVEL: "silent" } }).with({
        provide: FileSystemProvider,
        use: MemoryFileSystemProvider,
      });
      const fs = alepha.inject(FileSystemProvider);
      await fs.writeFile(path, swift);
      await alepha
        .inject(NativePush)
        .sync(
          "/app",
          { appId: "app.acme", appName: "Acme", scheme: "acme", push: {} },
          ["ios"],
        );
      return fs.readTextFile(path);
    };
    const count = (text: string, part: string) => text.split(part).length - 1;

    it("is kept by a delegate set before the launch finishes", async () => {
      const swift = await sync(template);
      expect(swift).toContain(
        "import Capacitor\nimport UserNotifications\n\nclass AppDelegate",
      );
      expect(swift).toContain(
        "UNUserNotificationCenter.current().delegate = launchTap",
      );
      // In the class, and the helper after it.
      expect(swift.indexOf("LaunchTap()")).toBeLessThan(
        swift.indexOf("\n}\n\n/// Keeps the tapped"),
      );
      expect(await sync(swift)).toBe(swift);
    });

    it("is added to a project that already has the token callbacks", async () => {
      const token =
        "didRegisterForRemoteNotificationsWithDeviceToken deviceToken";
      const swift = await sync(
        template.replace(
          "        return true\n    }\n",
          `        return true\n    }\n    func application(_ a: UIApplication, ${token}: Data) {}\n`,
        ),
      );
      expect(count(swift, token)).toBe(1);
      expect(count(swift, "class LaunchTap")).toBe(1);
    });

    it("leaves an app its own notification delegate, or its own launch step", async () => {
      for (const own of [
        "UNUserNotificationCenter.current().delegate = self",
        "// willFinishLaunchingWithOptions",
      ]) {
        const swift = await sync(template.replace("return true", own));
        expect(swift).not.toContain("LaunchTap");
      }
    });
  });
});
