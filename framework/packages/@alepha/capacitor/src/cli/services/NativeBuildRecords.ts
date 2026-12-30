import { $inject, AlephaError } from "alepha";
import { FileSystemProvider } from "alepha/system";

import type { CapacitorPlatform } from "../atoms/capacitorOptions.ts";
import {
  type CapacitorBuildRecord,
  capacitorBuildRecordSchema,
} from "../schemas/capacitorBuildRecordSchema.ts";
import { NativeFingerprint, type NativeInputs } from "./NativeFingerprint.ts";

/**
 * What {@link NativeFingerprint} computes for the project as it is now.
 */
export type CurrentInputs = NativeInputs & {
  published?: Record<string, NativeInputs>;
};

/**
 * `capacitor.builds.json`: every native binary `alepha capacitor build`
 * produced, beside `capacitor.config.ts` and tracked in git, so any machine
 * that later publishes a web layer sees the same set of binaries it may run
 * on.
 *
 * Written by `build` only, after the native build succeeded. `sync` and
 * `dev` never write here: a binary that was not built here, or a
 * live-reload binary that never receives a bundle, has nothing to record.
 */
export class NativeBuildRecords {
  public static readonly FILE = "capacitor.builds.json";

  protected readonly fs = $inject(FileSystemProvider);

  /**
   * The build number the stores read, from the native project itself: iOS
   * `CURRENT_PROJECT_VERSION`, Android `versionCode`. The plugin does not own
   * version numbers; bumping one is a native change and happens there.
   */
  public async versionBuild(
    root: string,
    platform: CapacitorPlatform,
  ): Promise<string> {
    if (platform === "ios") {
      const path = this.fs.join(root, "ios/App/App.xcodeproj/project.pbxproj");
      const pbxproj = await this.fs.readTextFile(path);
      const values = new Set(
        [...pbxproj.matchAll(/CURRENT_PROJECT_VERSION = ([^;]+);/g)].map(
          (match) => match[1].trim().replace(/^"|"$/g, ""),
        ),
      );
      if (values.size !== 1) {
        throw new AlephaError(
          values.size === 0
            ? "ios/App/App.xcodeproj sets no CURRENT_PROJECT_VERSION. Set the build number in Xcode (target App, General, Build)."
            : `ios/App/App.xcodeproj sets several CURRENT_PROJECT_VERSION values (${[...values].join(", ")}). Give every configuration the same build number.`,
        );
      }
      return [...values][0];
    }

    const gradle = await this.fs.readTextFile(
      this.fs.join(root, "android/app/build.gradle"),
    );
    const match = gradle.match(/^\s*versionCode\s+(\S+)/m);
    if (!match || !/^\d+$/.test(match[1])) {
      throw new AlephaError(
        `android/app/build.gradle needs an integer versionCode in defaultConfig${match ? `, not ${match[1]}` : ""}.`,
      );
    }
    return match[1];
  }

  /**
   * The version people read, as numbers, from the native project: iOS
   * `MARKETING_VERSION` (the highest, when targets disagree), Android
   * `versionName`. `undefined` when it is not written there as numbers, a
   * Gradle or Xcode variable for instance.
   */
  public async versionName(
    root: string,
    platform: CapacitorPlatform,
  ): Promise<string | undefined> {
    const [path, pattern] =
      platform === "ios"
        ? [
            "ios/App/App.xcodeproj/project.pbxproj",
            /MARKETING_VERSION = "?([^;"]+)"?;/g,
          ]
        : [
            "android/app/build.gradle",
            /^\s*versionName\s*=?\s*["']([^"']+)["']/gm,
          ];
    const text = await this.fs.readTextFile(this.fs.join(root, path));
    return [...text.matchAll(pattern)]
      .map((match) => match[1].trim())
      .filter((it) => /^\d+(\.\d+)*$/.test(it))
      .sort((a, b) => this.compareVersions(a, b))
      .at(-1);
  }

  /**
   * Order two versions by `major.minor.patch` alone, as the updater does: a
   * missing part is 0, whatever follows a dash is ignored.
   */
  public compareVersions(a: string, b: string): number {
    const left = this.versionCore(a);
    const right = this.versionCore(b);
    const index = left.findIndex((part, i) => part !== right[i]);
    return index < 0 ? 0 : left[index] - right[index];
  }

  /**
   * `1.0` is `[1, 0, 0]`, `1.4.0-beta.2` is `[1, 4, 0]`.
   */
  public versionCore(version: string): number[] {
    const parts = version.split(/[-+]/)[0].split(".");
    return [0, 1, 2].map((i) => Number.parseInt(parts[i] ?? "0", 10) || 0);
  }

  public async read(root: string): Promise<CapacitorBuildRecord[]> {
    const path = this.path(root);
    if (!(await this.fs.exists(path))) {
      return [];
    }
    let parsed: { records?: unknown[] };
    try {
      parsed = JSON.parse(await this.fs.readTextFile(path));
    } catch {
      throw new AlephaError(
        `${NativeBuildRecords.FILE} is not valid JSON. Restore it from git.`,
      );
    }
    return (parsed.records ?? []).map((record) =>
      capacitorBuildRecordSchema.parse(record),
    );
  }

  /**
   * Whether a build can never match this project again: it was recorded when
   * the fingerprint counted the version of `@alepha/capacitor`, and which
   * native files that version had is not known. The app needs one new build.
   */
  public incomparable(
    record: CapacitorBuildRecord,
    current: CurrentInputs,
  ): boolean {
    const input = record.inputs[`package:${NativeFingerprint.OWN_PACKAGE}`];
    return (
      input !== undefined &&
      !input.startsWith(NativeFingerprint.FILES_PREFIX) &&
      !current.published?.[input]
    );
  }

  /**
   * Whether a build came from the same native inputs as the project has now.
   */
  public matches(
    record: CapacitorBuildRecord,
    current: CurrentInputs,
  ): boolean {
    return record.fingerprint === this.formOf(record, current).fingerprint;
  }

  /**
   * The project's inputs in the form the record was made in: a record that
   * names a published version of `@alepha/capacitor` is compared with what
   * that version would have counted.
   */
  protected formOf(
    record: CapacitorBuildRecord,
    current: CurrentInputs,
  ): NativeInputs {
    const input = record.inputs[`package:${NativeFingerprint.OWN_PACKAGE}`];
    return (input && current.published?.[input]) || current;
  }

  /**
   * Whether a build under this key may go ahead: `new` when the key was never
   * built, `known` when it was, from the same inputs. Refused when it was
   * built from other inputs, naming the inputs that moved.
   */
  public check(
    records: CapacitorBuildRecord[],
    candidate: {
      appId: string;
      platform: CapacitorPlatform;
      versionBuild: string;
      variant?: string;
    } & CurrentInputs,
  ): "new" | "known" {
    const existing = records.find(
      (record) =>
        record.appId === candidate.appId &&
        record.platform === candidate.platform &&
        record.versionBuild === candidate.versionBuild &&
        record.variant === (candidate.variant ?? "base"),
    );
    if (!existing) {
      return "new";
    }
    if (this.matches(existing, candidate)) {
      return "known";
    }

    const bump = `Bump the native build number (${candidate.platform === "ios" ? "CURRENT_PROJECT_VERSION" : "versionCode"}), then build again.`;
    if (this.incomparable(existing, candidate)) {
      throw new AlephaError(
        `${candidate.platform} build ${candidate.versionBuild} of ${candidate.appId} was recorded by an older ${NativeFingerprint.OWN_PACKAGE}, which counted its own version instead of its native files: the two cannot be compared. ${bump} This is needed once.`,
      );
    }

    const { inputs } = this.formOf(existing, candidate);
    const keys = new Set([
      ...Object.keys(existing.inputs),
      ...Object.keys(inputs),
    ]);
    const moved = [...keys]
      .filter((key) => existing.inputs[key] !== inputs[key])
      .sort();
    throw new AlephaError(
      `${candidate.platform} build ${candidate.versionBuild} of ${candidate.appId} was already built from other native inputs. ${bump} Changed: ${moved.join(", ")}.`,
    );
  }

  /**
   * Append one record. Never rewrites an existing one.
   */
  public async append(
    root: string,
    record: CapacitorBuildRecord,
  ): Promise<void> {
    const records = await this.read(root);
    records.push(capacitorBuildRecordSchema.parse(record));
    await this.fs.writeFile(
      this.path(root),
      `${JSON.stringify({ records }, null, 2)}\n`,
    );
  }

  protected path(root: string): string {
    return this.fs.join(root, NativeBuildRecords.FILE);
  }
}
