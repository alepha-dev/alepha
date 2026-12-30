import { Alepha } from "alepha";
import { FileSystemProvider, MemoryFileSystemProvider } from "alepha/system";
import { describe, it } from "vitest";

import type { CapacitorBuildRecord } from "../schemas/capacitorBuildRecordSchema.ts";
import { NativeBuildRecords } from "../services/NativeBuildRecords.ts";
import { seedNativeProject } from "./memoryProject.ts";

const ROOT = "/app";

const setup = async () => {
  const alepha = Alepha.create().with({
    provide: FileSystemProvider,
    use: MemoryFileSystemProvider,
  });
  const fs = alepha.inject(MemoryFileSystemProvider);
  await seedNativeProject(fs, ROOT);
  return { fs, records: alepha.inject(NativeBuildRecords) };
};

const record = (
  overrides: Partial<CapacitorBuildRecord> = {},
): CapacitorBuildRecord => ({
  appId: "dev.alepha.mobile",
  platform: "android",
  versionBuild: "1",
  variant: "base",
  configuration: "debug",
  fingerprint: "aaa",
  inputs: {
    "file:android/app/build.gradle": "1",
    "package:@capacitor/core": "8.5.2",
  },
  signing: "debug",
  artifact: { path: "app.apk", sha256: "f00" },
  builtAt: "2026-10-04T00:00:00.000Z",
  ...overrides,
});

describe("NativeBuildRecords", () => {
  describe("versionBuild", () => {
    it("reads iOS CURRENT_PROJECT_VERSION and Android versionCode", async ({
      expect,
    }) => {
      const { records } = await setup();

      expect(await records.versionBuild(ROOT, "ios")).toBe("1");
      expect(await records.versionBuild(ROOT, "android")).toBe("1");
    });

    it("refuses an Android versionCode that is missing or not an integer", async ({
      expect,
    }) => {
      const { fs, records } = await setup();
      await fs.writeFile(`${ROOT}/android/app/build.gradle`, "android {}");
      await expect(records.versionBuild(ROOT, "android")).rejects.toThrow(
        /integer versionCode/,
      );

      await fs.writeFile(
        `${ROOT}/android/app/build.gradle`,
        "    versionCode rootProject.ext.code\n",
      );
      await expect(records.versionBuild(ROOT, "android")).rejects.toThrow(
        /not rootProject\.ext\.code/,
      );
    });

    it("refuses iOS configurations that disagree on the build number", async ({
      expect,
    }) => {
      const { fs, records } = await setup();
      await fs.writeFile(
        `${ROOT}/ios/App/App.xcodeproj/project.pbxproj`,
        "CURRENT_PROJECT_VERSION = 1;\nCURRENT_PROJECT_VERSION = 2;\n",
      );

      await expect(records.versionBuild(ROOT, "ios")).rejects.toThrow(
        /several CURRENT_PROJECT_VERSION/,
      );
    });
  });

  describe("versionName", () => {
    it("reads iOS MARKETING_VERSION and Android versionName", async ({
      expect,
    }) => {
      const { records } = await setup();

      expect(await records.versionName(ROOT, "ios")).toBe("1.0");
      expect(await records.versionName(ROOT, "android")).toBe("1.0");
    });

    it("takes the highest of several, and nothing from a variable", async ({
      expect,
    }) => {
      const { fs, records } = await setup();
      const pbxproj = `${ROOT}/ios/App/App.xcodeproj/project.pbxproj`;
      const gradle = `${ROOT}/android/app/build.gradle`;

      await fs.writeFile(
        pbxproj,
        'MARKETING_VERSION = 1.9;\nMARKETING_VERSION = "1.10.2";\n',
      );
      expect(await records.versionName(ROOT, "ios")).toBe("1.10.2");
      await fs.writeFile(pbxproj, 'MARKETING_VERSION = "$(APP_VERSION)";\n');
      expect(await records.versionName(ROOT, "ios")).toBeUndefined();

      await fs.writeFile(gradle, "    versionName = '2.3.1'\n");
      expect(await records.versionName(ROOT, "android")).toBe("2.3.1");
      await fs.writeFile(gradle, "    versionName rootProject.ext.name\n");
      expect(await records.versionName(ROOT, "android")).toBeUndefined();
    });
  });

  describe("check", () => {
    it("answers new for an unknown key and known for the same inputs", async ({
      expect,
    }) => {
      const { records } = await setup();
      const existing = [record()];

      expect(records.check(existing, { ...record(), versionBuild: "2" })).toBe(
        "new",
      );
      expect(records.check(existing, record())).toBe("known");
    });

    it("refuses a known key from other inputs, naming what moved", async ({
      expect,
    }) => {
      const { records } = await setup();
      const moved = record({
        fingerprint: "bbb",
        inputs: {
          "file:android/app/build.gradle": "2",
          "package:@capacitor/core": "8.5.2",
        },
      });

      expect(() => records.check([record()], moved)).toThrow(
        /Bump the native build number \(versionCode\).*file:android\/app\/build\.gradle/,
      );
    });
  });

  it("asks once for a new build when the record counts @alepha/capacitor by its version", async ({
    expect,
  }) => {
    const { records } = await setup();
    const old = record({ inputs: { "package:@alepha/capacitor": "0.37.0" } });
    const now = record({
      fingerprint: "bbb",
      inputs: { "package:@alepha/capacitor": "sha256:abc" },
    });

    expect(records.incomparable(old, now)).toBe(true);
    expect(records.incomparable(now, now)).toBe(false);
    expect(records.incomparable(record(), now)).toBe(false);
    expect(() => records.check([old], now)).toThrow(
      /recorded by an older @alepha\/capacitor.*Bump the native build number \(versionCode\).*needed once/,
    );
    expect(records.check([old], { ...now, versionBuild: "2" })).toBe("new");
  });

  it("compares a record naming a published version with what that version counted", async ({
    expect,
  }) => {
    const { records } = await setup();
    const old = record({
      inputs: {
        "file:android/capacitor.settings.gradle": "raw",
        "package:@alepha/capacitor": "1.8.0",
      },
    });
    const now = record({
      fingerprint: "bbb",
      inputs: {
        "file:android/capacitor.settings.gradle": "without paths",
        "package:@alepha/capacitor": "sha256:abc",
      },
    });
    const as = (fingerprint: string, own: string) => ({
      ...now,
      published: {
        "1.8.0": {
          fingerprint,
          inputs: { ...old.inputs, "package:@alepha/capacitor": own },
        },
      },
    });

    expect(records.check([old], as("aaa", "1.8.0"))).toBe("known");
    // Refused for what moved, not for how it was recorded.
    expect(() => records.check([old], as("ccc", "sha256:abc"))).toThrow(
      /already built from other native inputs.*Changed: package:@alepha\/capacitor\.$/,
    );
  });

  it("appends without touching what was recorded before", async ({
    expect,
  }) => {
    const { records } = await setup();
    await records.append(ROOT, record());
    await records.append(ROOT, record({ versionBuild: "2", fingerprint: "c" }));

    const all = await records.read(ROOT);
    expect(all.map((r) => r.versionBuild)).toEqual(["1", "2"]);
    expect(all[0]).toEqual(record());
  });
});
