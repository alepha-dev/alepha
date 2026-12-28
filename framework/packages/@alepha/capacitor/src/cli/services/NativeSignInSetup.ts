import { $inject, AlephaError } from "alepha";
import { $logger } from "alepha/logger";
import { FileSystemProvider } from "alepha/system";

import type {
  CapacitorOptions,
  CapacitorPlatform,
} from "../atoms/capacitorOptions.ts";
import { NativeXcodeProject } from "./NativeXcodeProject.ts";

/**
 * What the phone's own sign-in sheets need in the native projects, written
 * by `alepha capacitor sync` from `capacitor({ signIn })`:
 *
 * - iOS, with `apple`: the "Sign in with Apple" entitlement, in the file the
 *   App target signs with;
 * - Android, with `google.webClientId`: `alepha.googleSignIn=true` in
 *   `gradle.properties`, which makes this package's Android library ship
 *   Google's own. Without it, an app carries none of them.
 *
 * Google on iOS needs nothing: the plugin runs Google's flow for installed
 * apps in the system's authentication session.
 */
export class NativeSignInSetup {
  protected readonly fs = $inject(FileSystemProvider);
  protected readonly log = $logger();
  protected readonly xcode = $inject(NativeXcodeProject);

  protected static readonly APPLE = "com.apple.developer.applesignin";
  protected static readonly GOOGLE = "alepha.googleSignIn";

  public async sync(
    root: string,
    options: CapacitorOptions,
    platforms: CapacitorPlatform[],
  ): Promise<void> {
    if (platforms.includes("ios") && options.signIn?.apple) {
      await this.syncApple(root);
    }
    if (platforms.includes("android")) {
      await this.syncGoogle(root, !!options.signIn?.google?.webClientId);
    }
  }

  protected async syncApple(root: string): Promise<void> {
    const app = this.fs.join(root, "ios", "App");
    const project = this.fs.join(app, "App.xcodeproj", "project.pbxproj");
    let paths = ["App/App.entitlements"];
    if (await this.fs.exists(project)) {
      const current = await this.fs.readTextFile(project);
      try {
        const next = this.xcode.setEntitlements(current, paths[0]);
        if (next !== current) {
          await this.fs.writeFile(project, next);
        }
        paths = this.xcode.entitlements(next);
      } catch (error) {
        if (!(error instanceof AlephaError)) throw error;
        this.log.warn(
          `${error.message} In Xcode, add the "Sign in with Apple" capability to the App target.`,
        );
        return;
      }
    }

    for (const path of paths) {
      // Built from a setting, such as "$(TARGET_NAME)/App.entitlements".
      if (path.includes("$(")) {
        this.log.warn(
          `The App target signs with ${path}: add ${NativeSignInSetup.APPLE} to it for Apple's sign-in sheet.`,
        );
        continue;
      }
      await this.addEntitlement(this.fs.join(app, path));
    }
  }

  protected async addEntitlement(path: string): Promise<void> {
    const plist = (await this.fs.exists(path))
      ? await this.fs.readTextFile(path)
      : `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
</dict>
</plist>
`;
    if (plist.includes(NativeSignInSetup.APPLE)) return;

    const entry = `\t<key>${NativeSignInSetup.APPLE}</key>\n\t<array>\n\t\t<string>Default</string>\n\t</array>\n`;
    const next = plist
      .replace(/<dict\s*\/>\s*(<\/plist>)/, "<dict>\n</dict>\n$1")
      .replace(/(<\/dict>\s*<\/plist>)/, (end) => `${entry}${end}`);
    await this.fs.writeFile(path, next);
  }

  protected async syncGoogle(root: string, enabled: boolean): Promise<void> {
    const path = this.fs.join(root, "android", "gradle.properties");
    const current = (await this.fs.exists(path))
      ? await this.fs.readTextFile(path)
      : "";
    const line = /^alepha\.googleSignIn=.*\n?/m;
    const without = current.replace(line, "");
    if (!enabled) {
      if (without !== current) {
        await this.fs.writeFile(path, without);
      }
      return;
    }
    if (current.includes(`${NativeSignInSetup.GOOGLE}=true`)) return;
    const base =
      without === "" || without.endsWith("\n") ? without : `${without}\n`;
    await this.fs.writeFile(path, `${base}${NativeSignInSetup.GOOGLE}=true\n`);
  }
}
