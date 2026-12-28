import { Alepha } from "alepha";
import { FileSystemProvider, MemoryFileSystemProvider } from "alepha/system";
import { describe, it } from "vitest";

import type { CapacitorOptions } from "../atoms/capacitorOptions.ts";
import { NativePush } from "../services/NativePush.ts";
import { NativeSignInSetup } from "../services/NativeSignInSetup.ts";
import { xcodeTemplate } from "./fixtures.ts";

const options: CapacitorOptions = {
  appId: "com.example.acme",
  appName: "Acme",
  scheme: "acme",
};
const ENTITLEMENTS = "/app/ios/App/App/App.entitlements";
const PROJECT = "/app/ios/App/App.xcodeproj/project.pbxproj";
const GRADLE = "/app/android/gradle.properties";

const boot = async () => {
  const alepha = Alepha.create({ env: { LOG_LEVEL: "silent" } }).with({
    provide: FileSystemProvider,
    use: MemoryFileSystemProvider,
  });
  const fs = alepha.inject(MemoryFileSystemProvider);
  await fs.writeFile(PROJECT, await xcodeTemplate("spm"));
  return {
    fs,
    push: alepha.inject(NativePush),
    setup: alepha.inject(NativeSignInSetup),
  };
};

describe("NativeSignInSetup", () => {
  it("adds Apple's entitlement beside the one push needs, once", async ({
    expect,
  }) => {
    const { fs, push, setup } = await boot();
    const both = { ...options, push: {}, signIn: { apple: true } };
    await push.sync("/app", both, ["ios"]);
    await setup.sync("/app", both, ["ios"]);
    const first = await fs.readTextFile(ENTITLEMENTS);
    expect(first).toContain("aps-environment");
    expect(first).toMatch(
      /<key>com\.apple\.developer\.applesignin<\/key>\s*<array>\s*<string>Default<\/string>\s*<\/array>/,
    );
    await setup.sync("/app", both, ["ios"]);
    expect(await fs.readTextFile(ENTITLEMENTS)).toBe(first);
  });

  it("signs the App target with the file when nothing wrote one yet", async ({
    expect,
  }) => {
    const { fs, setup } = await boot();
    await setup.sync("/app", { ...options, signIn: { apple: true } }, ["ios"]);
    expect(await fs.readTextFile(ENTITLEMENTS)).toContain("applesignin");
    expect(await fs.readTextFile(PROJECT)).toContain(
      "CODE_SIGN_ENTITLEMENTS = App/App.entitlements;",
    );
  });

  it("ships Google's libraries only while the app asks for them", async ({
    expect,
  }) => {
    const { fs, setup } = await boot();
    await fs.writeFile(GRADLE, "android.useAndroidX=true");
    const google = {
      ...options,
      signIn: { google: { webClientId: "web.apps.googleusercontent.com" } },
    };
    await setup.sync("/app", google, ["android"]);
    await setup.sync("/app", google, ["android"]);
    expect(await fs.readTextFile(GRADLE)).toBe(
      "android.useAndroidX=true\nalepha.googleSignIn=true\n",
    );

    await setup.sync("/app", options, ["android"]);
    expect(await fs.readTextFile(GRADLE)).toBe("android.useAndroidX=true\n");
  });

  it("touches nothing for an app that declares no sheet", async ({
    expect,
  }) => {
    const { fs, setup } = await boot();
    await setup.sync("/app", options, ["ios", "android"]);
    expect(await fs.exists(ENTITLEMENTS)).toBe(false);
    expect(await fs.exists(GRADLE)).toBe(false);
  });
});
