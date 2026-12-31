import { createHash } from "node:crypto";

import { Alepha } from "alepha";
import { FileSystemProvider, MemoryFileSystemProvider } from "alepha/system";
import { describe, it } from "vitest";

import { NativeFingerprint } from "../services/NativeFingerprint.ts";
import {
  seedNativeProject,
  WindowsMemoryFileSystemProvider,
} from "./memoryProject.ts";

const ROOT = "/app";
const identity = {
  appId: "dev.alepha.mobile",
  appName: "Mobile",
  scheme: "mobile",
  variant: "base",
};

const setup = async (
  provider: typeof MemoryFileSystemProvider = MemoryFileSystemProvider,
  service: typeof NativeFingerprint = NativeFingerprint,
) => {
  const alepha = Alepha.create()
    .with({ provide: FileSystemProvider, use: provider })
    .with({ provide: NativeFingerprint, use: service });
  const fs = alepha.inject(provider);
  await seedNativeProject(fs, ROOT);
  const fingerprint = alepha.inject(NativeFingerprint);
  const compute = (platform: "ios" | "android" = "android") =>
    fingerprint.compute({ root: ROOT, platform, identity });
  return { fs, fingerprint, compute };
};

describe("NativeFingerprint", () => {
  it("is stable for unchanged inputs", async ({ expect }) => {
    const { compute } = await setup();

    expect((await compute()).fingerprint).toBe((await compute()).fingerprint);
  });

  it("ignores the config.xml cap sync writes, so a fresh checkout's first build agrees with the next", async ({
    expect,
  }) => {
    // A fresh checkout has no config.xml until the first sync writes it.
    const { fs, compute } = await setup();
    const before = (await compute()).fingerprint;

    await fs.writeFile(
      `${ROOT}/android/app/src/main/res/xml/config.xml`,
      '<widget><access origin="*" /></widget>',
    );

    expect((await compute()).fingerprint).toBe(before);
  });

  it("reads the native sources and Gradle files, not build products or generated assets", async ({
    expect,
  }) => {
    const { compute } = await setup();

    const files = Object.keys((await compute()).inputs)
      .filter((key) => key.startsWith("file:"))
      .sort();

    expect(files).toEqual([
      "file:android/app/build.gradle",
      "file:android/app/src/main/AndroidManifest.xml",
      "file:android/app/src/main/java/dev/alepha/mobile/MainActivity.java",
      "file:android/app/src/main/res/values/strings.xml",
      "file:android/build.gradle",
    ]);
  });

  it("lists the platform packages and the installed plugins, nothing else", async ({
    expect,
  }) => {
    const { compute } = await setup();

    const packages = Object.keys((await compute("ios")).inputs)
      .filter((key) => key.startsWith("package:"))
      .sort();

    expect(packages).toEqual([
      "package:@capacitor/core",
      "package:@capacitor/haptics",
      "package:@capacitor/ios",
    ]);
  });

  it("moves when a native file or a plugin version moves", async ({
    expect,
  }) => {
    const { fs, compute } = await setup();
    const before = (await compute()).fingerprint;

    await fs.writeFile(`${ROOT}/android/build.gradle`, "buildscript { x }");
    const afterGradle = (await compute()).fingerprint;
    expect(afterGradle).not.toBe(before);

    await fs.writeFile(
      "/node_modules/@capacitor/haptics/package.json",
      JSON.stringify({ version: "8.0.3", capacitor: {} }),
    );
    expect((await compute()).fingerprint).not.toBe(afterGradle);
  });

  describe("@alepha/capacitor", () => {
    const OWN = "/node_modules/@alepha/capacitor";
    const MANIFEST = [
      "let package = Package(",
      "    platforms: [.iOS(.v16)],",
      "    dependencies: [",
      '        .package(url: "https://github.com/ionic-team/capacitor.git", from: "9.0.0")',
      "    ],",
      '    targets: [.target(dependencies: [.product(name: "Capacitor", package: "capacitor")])]',
      ")",
    ].join("\n");

    const install = async (fs: MemoryFileSystemProvider, version = "1.0.0") => {
      const path = `${ROOT}/package.json`;
      const pkg = JSON.parse(await fs.readTextFile(path));
      pkg.dependencies["@alepha/capacitor"] = version;
      await fs.writeFile(path, JSON.stringify(pkg));
      await fs.writeFile(
        `${OWN}/package.json`,
        JSON.stringify({ version, capacitor: { ios: {}, android: {} } }),
      );
      await fs.writeFile(`${OWN}/Package.swift`, MANIFEST);
      await fs.writeFile(`${OWN}/ios/Sources/Own/A.swift`, "swift");
      await fs.writeFile(`${OWN}/android/build.gradle`, "gradle");
      await fs.writeFile(`${OWN}/android/src/main/java/A.java`, "java");
    };

    const both = async (
      compute: (platform: "ios" | "android") => Promise<{
        fingerprint: string;
      }>,
    ) => ({
      ios: (await compute("ios")).fingerprint,
      android: (await compute("android")).fingerprint,
    });

    it("keeps the fingerprint when only its version moves", async ({
      expect,
    }) => {
      const { fs, compute } = await setup();
      await install(fs, "1.0.0");
      const before = await both(compute);

      await install(fs, "1.1.0");

      expect(await both(compute)).toEqual(before);
    });

    it("moves the platform whose native file changed under the same version", async ({
      expect,
    }) => {
      const { fs, compute } = await setup();
      await install(fs);
      const before = await both(compute);

      await fs.writeFile(`${OWN}/android/src/main/java/Sheet.java`, "sheet");
      const added = await both(compute);
      expect(added.android).not.toBe(before.android);
      expect(added.ios).toBe(before.ios);

      await fs.writeFile(`${OWN}/ios/Sources/Own/A.swift`, "swift 2");
      expect((await both(compute)).ios).not.toBe(before.ios);
    });

    it("still gives the fingerprint 1.8.0 recorded while its native files are the same, and no longer once one or another input moved", async ({
      expect,
    }) => {
      const settings = `${ROOT}/android/capacitor.settings.gradle`;
      const text = "new File('../node_modules/@alepha/capacitor/android')";
      // The fixture's files stand for those of the published 1.8.0.
      const files = { ios: "", android: "" };
      class Published extends NativeFingerprint {
        protected override readonly publishedFiles = { "1.8.0": files };
      }
      const { fs, fingerprint, compute } = await setup(
        MemoryFileSystemProvider,
        Published,
      );
      await install(fs, "1.8.0");
      await fs.writeFile(settings, text);
      files.android = (await compute()).inputs["package:@alepha/capacitor"];

      // What 1.8.0 recorded: its version, and the raw settings file.
      const { inputs } = await compute();
      const recorded = fingerprint.hashInputs({
        ...inputs,
        "package:@alepha/capacitor": "1.8.0",
        "file:android/capacitor.settings.gradle": createHash("sha256")
          .update(text)
          .digest("hex"),
      });
      await install(fs, "1.9.0");
      const now = async () =>
        (await compute()).published["1.8.0"].fingerprint === recorded;
      expect(await now()).toBe(true);

      await fs.writeFile(settings, text.replace("../", "../../"));
      expect(await now()).toBe(false);
      await fs.writeFile(settings, text);
      expect(await now()).toBe(true);

      await fs.writeFile(`${OWN}/android/src/main/java/Sheet.java`, "sheet");
      expect(await now()).toBe(false);
    });

    it("ignores its build products and files it does not publish", async ({
      expect,
    }) => {
      const { fs, compute } = await setup();
      await install(fs);
      const before = await both(compute);

      await fs.writeFile(`${OWN}/android/build/outputs/a.aar`, "aar");
      await fs.writeFile(`${OWN}/android/src/test/ATest.java`, "test");
      await fs.writeFile(`${OWN}/dist/cli/index.js`, "js");

      expect(await both(compute)).toEqual(before);
    });

    it("keeps the fingerprint through the rewrite cap sync makes of its manifest, and moves for a new dependency", async ({
      expect,
    }) => {
      const { fs, compute } = await setup();
      await install(fs);
      const before = (await compute("ios")).fingerprint;

      await fs.writeFile(
        `${OWN}/Package.swift`,
        MANIFEST.replace(
          /\.package\(.*\)/,
          '.package(name: "capacitor-ios", path: "../../../app/ios/App/CapApp-SPM/symlinks/capacitor-ios")',
        )
          .replace('package: "capacitor"', 'package: "capacitor-ios"')
          .replace(".v16", ".v17"),
      );
      expect((await compute("ios")).fingerprint).toBe(before);

      await fs.writeFile(
        `${OWN}/Package.swift`,
        MANIFEST.replace(
          "dependencies: [\n",
          'dependencies: [\n        .package(url: "https://github.com/acme/sheet.git", from: "1.0.0"),\n',
        ),
      );
      expect((await compute("ios")).fingerprint).not.toBe(before);
    });
  });

  it("does not move when a plugin is installed at another path, and does when one is added", async ({
    expect,
  }) => {
    const { fs, compute } = await setup();
    const write = async (folder: string, extra = "") => {
      await fs.writeFile(
        `${ROOT}/android/capacitor.settings.gradle`,
        `include ':capacitor-haptics'\nproject(':capacitor-haptics').projectDir = new File('${folder}/@capacitor/haptics/android')\n${extra}`,
      );
      await fs.writeFile(
        `${ROOT}/ios/App/CapApp-SPM/Package.swift`,
        `.package(name: "CapacitorHaptics", path: "${folder}/@capacitor/haptics")\n${extra}`,
      );
      return [
        (await compute("ios")).fingerprint,
        (await compute("android")).fingerprint,
      ];
    };
    const before = await write("../node_modules");

    expect(await write("../../../node_modules")).toEqual(before);
    const added = await write("../node_modules", "include ':another'");
    expect(added[0]).not.toBe(before[0]);
    expect(added[1]).not.toBe(before[1]);
  });

  it("does not move for the lockfile, the web layer or an icon", async ({
    expect,
  }) => {
    const { fs, compute } = await setup();
    const before = (await compute("ios")).fingerprint;

    await fs.writeFile(`${ROOT}/yarn.lock`, "lodash@4");
    await fs.writeFile(`${ROOT}/ios/App/App/public/index.html`, "<html>2");
    await fs.writeFile(
      `${ROOT}/ios/App/App/Assets.xcassets/AppIcon.appiconset/Contents.json`,
      "{ }",
    );

    expect((await compute("ios")).fingerprint).toBe(before);
  });

  it("reads the same files and hashes on Windows, where listings use backslashes", async ({
    expect,
  }) => {
    const posix = await setup();
    const windows = await setup(WindowsMemoryFileSystemProvider);

    for (const platform of ["android", "ios"] as const) {
      expect((await windows.compute(platform)).inputs).toEqual(
        (await posix.compute(platform)).inputs,
      );
    }
    // An iOS .app is a directory: hashed by its relative paths too.
    const app = `${ROOT}/ios/App/App`;
    expect(await windows.fingerprint.hashArtifact(app)).toBe(
      await posix.fingerprint.hashArtifact(app),
    );
  });

  it("counts a plugin of devDependencies as one of dependencies", async ({
    expect,
  }) => {
    const { fs, compute } = await setup();
    const declared = await compute();
    const path = `${ROOT}/package.json`;
    const pkg = JSON.parse(await fs.readTextFile(path));
    pkg.devDependencies["@capacitor/haptics"] =
      pkg.dependencies["@capacitor/haptics"];
    delete pkg.dependencies["@capacitor/haptics"];
    await fs.writeFile(path, JSON.stringify(pkg));

    const moved = await compute();
    expect(moved.inputs["package:@capacitor/haptics"]).toBe("8.0.2");
    expect(moved.fingerprint).toBe(declared.fingerprint);
    // A development tool that is no plugin stays out.
    expect(moved.inputs).not.toHaveProperty("package:@capacitor/cli");

    await fs.writeFile(
      "/node_modules/@capacitor/haptics/package.json",
      JSON.stringify({ version: "8.1.0", capacitor: { ios: {} } }),
    );
    expect((await compute()).fingerprint).not.toBe(declared.fingerprint);
  });
});
