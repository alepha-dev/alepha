import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";
import { promisify } from "node:util";

import { Alepha } from "alepha";
import {
  LogDestinationProvider,
  MemoryDestinationProvider,
} from "alepha/logger";
import { FileSystemProvider, MemoryFileSystemProvider } from "alepha/system";
import { describe, expect, it } from "vitest";

import type { CapacitorOptions } from "../atoms/capacitorOptions.ts";
import { NativePush } from "../services/NativePush.ts";

const PLIST = "GoogleService-Info.plist";
const PROJECT = "/app/ios/App/App.xcodeproj/project.pbxproj";
const options: CapacitorOptions = {
  appId: "app.acme.mobile",
  appName: "Acme",
  scheme: "acme",
  push: {},
};

/**
 * The project file of the template `cap add ios` unpacks, from the installed
 * `@capacitor/cli`: an update that moves an anchor fails here.
 */
const template = async (name: "spm" | "pods"): Promise<string> => {
  // The CLI is a dependency of the apps, hoisted beside this package.
  const cli = createRequire(import.meta.url).resolve(
    "@capacitor/cli/package.json",
  );
  const { stdout } = await promisify(execFile)("tar", [
    "-xzOf",
    join(cli, "..", "assets", `ios-${name}-template.tar.gz`),
    "--wildcards",
    "App/App.xcodeproj/project.pbxproj",
  ]);
  return stdout;
};

const boot = async (pbxproj: string, files: Record<string, string> = {}) => {
  const alepha = Alepha.create({ env: { LOG_LEVEL: "warn" } })
    .with({ provide: LogDestinationProvider, use: MemoryDestinationProvider })
    .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider });
  const fs = alepha.inject(MemoryFileSystemProvider);
  const push = alepha.inject(NativePush);
  const logs = alepha.inject(MemoryDestinationProvider);
  await fs.writeFile(PROJECT, pbxproj);
  for (const [path, content] of Object.entries(files)) {
    await fs.writeFile(path, content);
  }
  return {
    fs,
    logs,
    sync: async () => {
      await push.sync("/app", options, ["ios"]);
      return await fs.readTextFile(PROJECT);
    },
  };
};

/**
 * The lines `next` has and `previous` does not, trimmed.
 */
const added = (previous: string, next: string): string[] => {
  const before = new Set(previous.split("\n"));
  return next
    .split("\n")
    .filter((line) => !before.has(line))
    .map((line) => line.trim());
};

describe("NativeXcodeProject", () => {
  for (const name of ["spm", "pods"] as const) {
    it(`names both push files in Capacitor's ${name} template, once`, async () => {
      const original = await template(name);
      const { sync } = await boot(original, { [`/app/${PLIST}`]: "<plist/>" });

      const first = await sync();

      const lines = added(original, first);
      // Debug and Release of the target, not of the project.
      expect(
        first.match(/CODE_SIGN_ENTITLEMENTS = App\/App\.entitlements;/g),
      ).toHaveLength(2);
      expect(first).toMatch(
        /CODE_SIGN_ENTITLEMENTS = App\/App\.entitlements;\n\t{4}CODE_SIGN_STYLE = Automatic;/,
      );
      // The file, its group entry, its build file and its resources entry.
      expect(lines.filter((line) => line.includes(PLIST))).toHaveLength(4);
      const resources = first.slice(
        first.indexOf("/* Begin PBXResourcesBuildPhase section */"),
        first.indexOf("/* End PBXResourcesBuildPhase section */"),
      );
      expect(resources).toContain(`/* ${PLIST} in Resources */,`);
      // Nothing the template had is gone.
      expect(added(first, original)).toEqual([]);

      expect(await sync()).toBe(first);
    });
  }

  it("keeps entitlements the target already names, and says what they need", async () => {
    const original = (await template("spm")).replaceAll(
      "\t\t\t\tCODE_SIGN_STYLE = Automatic;",
      "\t\t\t\tCODE_SIGN_ENTITLEMENTS = App/Acme.entitlements;\n\t\t\t\tCODE_SIGN_STYLE = Automatic;",
    );
    const { sync, logs } = await boot(original);

    expect(await sync()).toBe(original);
    expect(
      logs.logs.some((entry) =>
        entry.message.includes("App/Acme.entitlements"),
      ),
    ).toBe(true);
  });

  it("leaves a plist added in Xcode as it is, and one missing from the resources gets there", async () => {
    const reference = `\t\tAAAAAAAAAAAAAAAAAAAAAAAA /* ${PLIST} */ = {isa = PBXFileReference; path = "${PLIST}"; sourceTree = "<group>"; };\n/* End PBXFileReference section */`;
    const original = (await template("spm")).replace(
      "/* End PBXFileReference section */",
      () => reference,
    );
    const { sync } = await boot(original, { [`/app/${PLIST}`]: "<plist/>" });

    const next = await sync();

    expect(next.match(/isa = PBXFileReference;.*GoogleService/g)).toHaveLength(
      1,
    );
    expect(next).toContain(`fileRef = AAAAAAAAAAAAAAAAAAAAAAAA /* ${PLIST} */`);
    expect(await sync()).toBe(next);
  });

  it("takes the plist out again when the file is not there, so the app still builds", async () => {
    const original = await template("spm");
    const { fs, sync } = await boot(original, {
      [`/app/${PLIST}`]: "<plist/>",
    });
    const withPlist = await sync();
    await fs.rm(`/app/${PLIST}`);
    await fs.rm(`/app/ios/App/App/${PLIST}`);

    const without = await sync();

    expect(withPlist).toContain(PLIST);
    expect(without).not.toContain(PLIST);
    expect(without).toContain("CODE_SIGN_ENTITLEMENTS");
  });

  it("says what to do by hand in a project it does not recognise", async () => {
    const { sync, logs } = await boot("// something else\n", {
      [`/app/${PLIST}`]: "<plist/>",
    });

    expect(await sync()).toBe("// something else\n");
    expect(
      logs.logs.some((entry) =>
        entry.message.includes("Code Signing Entitlements"),
      ),
    ).toBe(true);
  });
});
