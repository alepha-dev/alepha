import { win32 } from "node:path";

import {
  type LsOptions,
  MemoryFileSystemProvider,
  type MkdirOptions,
} from "alepha/system";

import { LinkedManifests } from "../services/LinkedManifests.ts";
import { capacitorTemplates } from "./fixtures.ts";

/**
 * Lay down, in memory, what `alepha capacitor init` leaves on disk: the app's
 * package.json, the installed Capacitor packages, and both native projects
 * with the files the build reads.
 */
export const seedNativeProject = async (
  fs: MemoryFileSystemProvider,
  root: string,
) => {
  await fs.writeFile(`${root}/yarn.lock`, "");
  await fs.writeFile(
    `${root}/package.json`,
    JSON.stringify({
      name: "mobile",
      dependencies: {
        "@capacitor/core": "8.5.2",
        "@capacitor/ios": "8.5.2",
        "@capacitor/android": "8.5.2",
        "@capacitor/haptics": "8.0.2",
        react: "19.3.0",
      },
      devDependencies: { "@capacitor/cli": "8.5.2" },
    }),
  );
  const installed: Record<string, Record<string, unknown>> = {
    "@capacitor/core": { version: "8.5.2" },
    "@capacitor/ios": { version: "8.5.2" },
    "@capacitor/android": { version: "8.5.2" },
    "@capacitor/haptics": { version: "8.0.2", capacitor: { ios: {} } },
    react: { version: "19.3.0" },
  };
  for (const [name, pkg] of Object.entries(installed)) {
    // Hoisted to the workspace root, as Yarn does in this repository.
    await fs.writeFile(
      `/node_modules/${name}/package.json`,
      JSON.stringify({ name, ...pkg }),
    );
  }

  await fs.writeFile(
    `${root}/ios/App/App.xcodeproj/project.pbxproj`,
    capacitorTemplates.pbxproj,
  );
  await fs.writeFile(
    `${root}/ios/App/App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved`,
    '{"pins":[]}',
  );
  await fs.writeFile(`${root}/ios/App/App/AppDelegate.swift`, "import UIKit");
  await fs.writeFile(
    `${root}/ios/App/App/Info.plist`,
    capacitorTemplates.infoPlist,
  );
  await fs.writeFile(
    `${root}/ios/App/App/Assets.xcassets/AppIcon.appiconset/Contents.json`,
    "{}",
  );
  await fs.writeFile(`${root}/ios/App/App/public/index.html`, "<html>");

  await fs.writeFile(
    `${root}/android/app/build.gradle`,
    capacitorTemplates.appBuildGradle,
  );
  await fs.writeFile(
    `${root}/android/app/src/main/res/values/strings.xml`,
    capacitorTemplates.stringsXml,
  );
  await fs.writeFile(`${root}/android/build.gradle`, "buildscript {}");
  await fs.writeFile(
    `${root}/android/app/src/main/AndroidManifest.xml`,
    capacitorTemplates.androidManifest,
  );
  await fs.writeFile(
    `${root}/android/app/src/main/java/dev/alepha/mobile/MainActivity.java`,
    "class MainActivity {}",
  );
  await fs.writeFile(
    `${root}/android/app/src/main/res/mipmap-hdpi/ic_launcher.png`,
    "png",
  );
  await fs.writeFile(
    `${root}/android/app/build/intermediates/whatever.bin`,
    "build product",
  );
};

/**
 * A memory file system answering paths the way the node provider does on
 * Windows: `join` and `resolve` with backslashes, `ls` entries with
 * backslashes. It records every directory made.
 */
export class WindowsMemoryFileSystemProvider extends MemoryFileSystemProvider {
  public readonly made: string[] = [];

  public override join(...paths: string[]): string {
    return win32.join(...paths);
  }

  public override resolve(...paths: string[]): string {
    return win32.resolve(...paths);
  }

  public override async ls(
    path: string,
    options?: LsOptions,
  ): Promise<string[]> {
    return (await super.ls(path, options)).map((it) =>
      it.replaceAll("/", "\\"),
    );
  }

  public override async mkdir(
    path: string,
    options?: MkdirOptions,
  ): Promise<void> {
    this.made.push(path);
    return super.mkdir(path, options);
  }
}

/**
 * The links of a workspace, which a memory file system has not.
 */
export class WorkspaceLinkedManifests extends LinkedManifests {
  public readonly links: Record<string, string> = {};

  protected override async realPath(path: string): Promise<string> {
    return this.links[path] ?? path;
  }
}

/** What `cap sync` leaves in a manifest: a path inside the app it synced. */
export const REWRITTEN_MANIFEST =
  '.package(name: "capacitor-ios", path: "../../app/ios/App/CapApp-SPM/symlinks/capacitor-ios")';

/** The manifest of a plugin linked from the workspace, as Git holds it. */
export const LINKED_MANIFEST = "/packages/haptics/Package.swift";

/**
 * Make `@capacitor/haptics` of {@link seedNativeProject} a package of the
 * workspace, and leave another plugin's manifest in `node_modules`.
 */
export const linkPlugin = async (
  fs: MemoryFileSystemProvider,
  manifests: WorkspaceLinkedManifests,
) => {
  manifests.links["/node_modules/@capacitor/haptics"] = "/packages/haptics";
  await fs.writeFile(LINKED_MANIFEST, "// as committed");
  await fs.writeFile("/node_modules/@capacitor/ios/Package.swift", "// ios");
};
