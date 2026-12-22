import { $inject, AlephaError } from "alepha";
import { $logger } from "alepha/logger";
import { FileSystemProvider } from "alepha/system";

import type {
  CapacitorOptions,
  CapacitorPlatform,
} from "../atoms/capacitorOptions.ts";
import { NativeXcodeProject } from "./NativeXcodeProject.ts";

/**
 * Wires Firebase push notification configuration into the Android and iOS
 * native projects during `alepha capacitor sync`.
 *
 * - Android: copies `google-services.json` into `android/app/google-services.json`
 *   (Capacitor's generated `android/app/build.gradle` already applies
 *   `com.google.gms.google-services` whenever that file exists).
 * - iOS: copies `GoogleService-Info.plist` into `ios/App/App/GoogleService-Info.plist`,
 *   ensures `UIBackgroundModes` includes `remote-notification` in `Info.plist`,
 *   ensures `ios/App/App/App.entitlements` declares `aps-environment`, and
 *   ensures `AppDelegate.swift` forwards APNs token callbacks to Capacitor's
 *   notification center (used by `@capacitor-firebase/messaging`), and keeps
 *   the tap that starts the app until Capacitor can take it. Both files are
 *   then named in the Xcode project ({@link NativeXcodeProject}), without
 *   which Xcode ignores them.
 */
export class NativePush {
  protected readonly fs = $inject(FileSystemProvider);
  protected readonly log = $logger();
  protected readonly xcode = $inject(NativeXcodeProject);

  public async sync(
    root: string,
    options: CapacitorOptions,
    platforms: CapacitorPlatform[],
  ): Promise<void> {
    if (!options.push) {
      return;
    }

    if (platforms.includes("android")) {
      await this.syncAndroid(root, options.push.androidConfig);
    }
    if (platforms.includes("ios")) {
      await this.syncIos(root, options.push.iosConfig);
    }
  }

  protected async syncAndroid(
    root: string,
    configPath = "google-services.json",
  ): Promise<void> {
    const src = this.fs.join(root, configPath);
    if (!(await this.fs.exists(src))) {
      this.log.warn(
        `Android push config not found at "${configPath}"; skipping copy.`,
      );
      return;
    }

    const dest = this.fs.join(root, "android", "app", "google-services.json");
    const content = await this.fs.readFile(src);
    await this.fs.writeFile(dest, content);
  }

  protected async syncIos(
    root: string,
    configPath = "GoogleService-Info.plist",
  ): Promise<void> {
    const appDir = this.fs.join(root, "ios", "App", "App");

    const src = this.fs.join(root, configPath);
    if (await this.fs.exists(src)) {
      const dest = this.fs.join(appDir, "GoogleService-Info.plist");
      await this.fs.writeFile(dest, await this.fs.readFile(src));
    } else {
      this.log.warn(
        `iOS push config not found at "${configPath}"; skipping copy.`,
      );
    }

    // Ensure UIBackgroundModes includes remote-notification in Info.plist
    const infoPlistPath = this.fs.join(appDir, "Info.plist");
    if (await this.fs.exists(infoPlistPath)) {
      const plist = await this.fs.readTextFile(infoPlistPath);
      if (!plist.includes("remote-notification")) {
        const updated = plist.includes("<key>UIBackgroundModes</key>")
          ? plist.replace(
              /(<key>UIBackgroundModes<\/key>\s*<array>)/,
              "$1\n\t\t<string>remote-notification</string>",
            )
          : plist.replace(
              /(<\/dict>\s*<\/plist>)/,
              "\t<key>UIBackgroundModes</key>\n\t<array>\n\t\t<string>remote-notification</string>\n\t</array>\n$1",
            );
        await this.fs.writeFile(infoPlistPath, updated);
      }
    }

    // Ensure App.entitlements exists with aps-environment
    const entitlementsPath = this.fs.join(appDir, "App.entitlements");
    if (!(await this.fs.exists(entitlementsPath))) {
      await this.fs.writeFile(
        entitlementsPath,
        `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>aps-environment</key>
\t<string>development</string>
</dict>
</plist>
`,
      );
    }

    await this.syncAppDelegate(this.fs.join(appDir, "AppDelegate.swift"));
    await this.syncXcodeProject(root, appDir);
  }

  /**
   * Adds to `AppDelegate.swift` what push needs and Capacitor's template does
   * not have, each once: the callbacks forwarding the APNs token, and
   * `LaunchTap`.
   *
   * iOS gives the tap that started the app to the notification delegate there
   * is when the launch finishes. Capacitor sets its own with the web view,
   * later, so without `LaunchTap` that tap is lost and the app opens on its
   * first page.
   */
  protected async syncAppDelegate(path: string): Promise<void> {
    if (!(await this.fs.exists(path))) return;
    const current = await this.fs.readTextFile(path);
    let swift = current;

    if (!swift.includes("didRegisterForRemoteNotificationsWithDeviceToken")) {
      swift = this.addToAppDelegate(
        swift,
        `
    func application(
        _ application: UIApplication,
        didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data
    ) {
        NotificationCenter.default.post(
            name: .capacitorDidRegisterForRemoteNotifications,
            object: deviceToken
        )
    }

    func application(
        _ application: UIApplication,
        didFailToRegisterForRemoteNotificationsWithError error: Error
    ) {
        NotificationCenter.default.post(
            name: .capacitorDidFailToRegisterForRemoteNotifications,
            object: error
        )
    }
`,
      );
    }
    // An app with its own notification delegate keeps its taps itself.
    if (
      !swift.includes("UNUserNotificationCenter") &&
      swift.includes("willFinishLaunchingWithOptions")
    ) {
      this.log.warn(
        "AppDelegate.swift has its own willFinishLaunchingWithOptions: set UNUserNotificationCenter.current().delegate in it, or a tapped notification that starts the app opens its first page.",
      );
    } else if (!swift.includes("UNUserNotificationCenter")) {
      swift = this.addToAppDelegate(
        swift,
        `
    private let launchTap = LaunchTap()

    func application(
        _ application: UIApplication,
        willFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        UNUserNotificationCenter.current().delegate = launchTap
        return true
    }
`,
        `
/// Keeps the tapped notification that started the app until Capacitor, which sets its own
/// notification delegate with the web view, can take it. iOS gives that tap to the delegate
/// there is when the launch finishes, and to nobody when there is none.
private final class LaunchTap: NSObject, UNUserNotificationCenterDelegate {
    private var response: UNNotificationResponse?
    private var observer: NSObjectProtocol?

    override init() {
        super.init()
        observer = NotificationCenter.default.addObserver(
            forName: .capacitorViewDidAppear,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            self?.handOver()
        }
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        self.response = response
        completionHandler()
    }

    private func handOver() {
        let center = UNUserNotificationCenter.current()
        guard let response = response, let delegate = center.delegate, delegate !== self else {
            return
        }
        self.response = nil
        delegate.userNotificationCenter?(center, didReceive: response, withCompletionHandler: {})
    }
}
`,
      );
      if (
        swift.includes("LaunchTap") &&
        !/^import UserNotifications$/m.test(swift)
      ) {
        swift = swift.replace(
          /^(?:import .*\n?)+/m,
          (imports) => `${imports.trimEnd()}\nimport UserNotifications\n`,
        );
      }
    }

    if (swift !== current) {
      await this.fs.writeFile(path, swift);
    }
  }

  /**
   * Adds `members` at the end of the `AppDelegate` class, and `after` at the
   * end of the file.
   */
  protected addToAppDelegate(
    swift: string,
    members: string,
    after = "",
  ): string {
    const start = swift.search(/\bclass AppDelegate\b/);
    const end = start === -1 ? -1 : swift.indexOf("\n}", start);
    if (end === -1) {
      this.log.warn(
        "No AppDelegate class found in AppDelegate.swift; push is not wired there.",
      );
      return swift;
    }
    return `${swift.slice(0, end + 1)}${members}${swift.slice(end + 1).trimEnd()}\n${after}`;
  }

  /**
   * Names `App.entitlements` and `GoogleService-Info.plist` in the Xcode
   * project. The plist only while it is on disk: it is usually kept out of
   * Git, and a project naming a missing resource does not build.
   */
  protected async syncXcodeProject(
    root: string,
    appDir: string,
  ): Promise<void> {
    const path = this.fs.join(
      root,
      "ios",
      "App",
      "App.xcodeproj",
      "project.pbxproj",
    );
    if (!(await this.fs.exists(path))) return;

    const plist = "GoogleService-Info.plist";
    const entitlements = "App/App.entitlements";
    const current = await this.fs.readTextFile(path);
    let next: string;
    try {
      next = this.xcode.setEntitlements(current, entitlements);
      next = (await this.fs.exists(this.fs.join(appDir, plist)))
        ? this.xcode.addPlistResource(next, plist)
        : this.xcode.removePlistResource(next, plist);
    } catch (error) {
      if (!(error instanceof AlephaError)) throw error;
      this.log.warn(
        `${error.message} In Xcode, add ${plist} to the App target and set its Code Signing Entitlements to ${entitlements}.`,
      );
      return;
    }

    const others = this.xcode
      .entitlements(next)
      .filter((it) => it !== entitlements);
    if (others.length > 0) {
      this.log.warn(
        `The App target signs with ${others.join(", ")}, kept as it is: push needs the aps-environment entitlement in it.`,
      );
    }
    if (next !== current) {
      await this.fs.writeFile(path, next);
    }
  }
}
