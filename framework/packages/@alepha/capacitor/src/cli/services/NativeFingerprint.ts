import { createHash } from "node:crypto";

import { $inject, AlephaError } from "alepha";
import { FileSystemProvider } from "alepha/system";

import type { CapacitorPlatform } from "../atoms/capacitorOptions.ts";

/**
 * A fingerprint, and the inputs it was made of.
 */
export interface NativeInputs {
  fingerprint: string;
  inputs: Record<string, string>;
}

/**
 * What a native binary is built from, reduced to one hash.
 *
 * Two binaries with the same fingerprint run the same native code, so a web
 * layer built for one runs on the other. The inputs, canonical and sorted:
 *
 * - the resolved version of `@capacitor/core`, the platform package, and
 *   every installed package Capacitor's own CLI treats as a plugin (a
 *   `capacitor` field in its `package.json`);
 * - for `@alepha/capacitor`, the native files the platform compiles, not its
 *   version: that one moves with every Alepha release, native change or not;
 * - the platform's native sources and configuration: on iOS the Xcode
 *   project, SPM's `Package.resolved` and the app's Swift, plists and
 *   storyboards; on Android the Gradle files, the manifest, the Java or
 *   Kotlin sources and `res/xml` and `res/values`;
 * - the identity: app id, name, scheme and variant.
 *
 * Deliberately left out: the root `yarn.lock` (an unrelated web dependency
 * bump would otherwise demand a native rebuild), where the plugins are
 * installed (`cap sync` writes each one's path), generated assets (icons,
 * splash, the copied web layer and the config files `cap sync` writes),
 * build products, credentials,
 * and the records file itself.
 */
export class NativeFingerprint {
  /**
   * The package counted by its native files.
   */
  public static readonly OWN_PACKAGE = "@alepha/capacitor";

  /**
   * What starts the input of {@link OWN_PACKAGE}. Without it, the input is a
   * version, as builds recorded by an older `@alepha/capacitor` have it.
   */
  public static readonly FILES_PREFIX = "sha256:";

  protected static readonly GRADLE_SETTINGS =
    "android/capacitor.settings.gradle";

  protected static readonly SPM_MANIFEST = "ios/App/CapApp-SPM/Package.swift";

  /**
   * The files where `cap sync` writes each plugin's path.
   */
  protected static readonly PATH_FILES = [
    NativeFingerprint.GRADLE_SETTINGS,
    NativeFingerprint.SPM_MANIFEST,
  ];

  protected readonly fs = $inject(FileSystemProvider);

  /**
   * The native files of the published versions a build recorded by its version
   * may name (#Q6661), as `hashOwnPackage` counts them. A published version is
   * immutable, so its record says which native files it had. Only 1.8.0: an
   * earlier number was also a workspace's while its native files moved.
   */
  protected readonly publishedFiles: Record<
    string,
    Record<CapacitorPlatform, string>
  > = {
    "1.8.0": {
      ios: "sha256:5bab82fa32bb375187e1129c0e6c01f33d886d7ed63f6882526cded95015e4e6",
      android:
        "sha256:269104e6296d53df8208d342d455d31b6e160dfaac1a67f1ad28b52a4fa89b42",
    },
  };

  /**
   * The files of {@link OWN_PACKAGE} one platform compiles, relative to the
   * package: what it publishes, so a workspace and an installed copy agree.
   */
  protected readonly ownFiles: Record<CapacitorPlatform, RegExp[]> = {
    ios: [/^Package\.swift$/, /^ios\/Sources\/.+$/],
    android: [
      /^android\/build\.gradle$/,
      /^android\/consumer-rules\.pro$/,
      /^android\/src\/main\/.+$/,
    ],
  };

  /**
   * The native files of one platform that count, relative to the root.
   */
  protected readonly includes: Record<CapacitorPlatform, RegExp[]> = {
    ios: [
      /^ios\/App\/App\.xcodeproj\/project\.pbxproj$/,
      /^ios\/App\/App\.xcodeproj\/project\.xcworkspace\/xcshareddata\/swiftpm\/Package\.resolved$/,
      /^ios\/App\/CapApp-SPM\/Package\.swift$/,
      /^ios\/[^/]+\.xcconfig$/,
      /^ios\/App\/App\/(?!public\/)(?!Assets\.xcassets\/)[^]*\.(swift|m|h|plist|storyboard|entitlements|xcconfig)$/,
    ],
    android: [
      /^android\/[^/]+\.gradle$/,
      /^android\/gradle\.properties$/,
      /^android\/gradle\/wrapper\/gradle-wrapper\.properties$/,
      /^android\/app\/[^/]+\.gradle$/,
      /^android\/app\/google-services\.json$/,
      /^android\/app\/proguard-rules\.pro$/,
      /^android\/app\/src\/main\/AndroidManifest\.xml$/,
      /^android\/app\/src\/main\/(java|kotlin)\/.+\.(java|kt)$/,
      // `res/xml/config.xml` is written by `cap sync` (Capacitor's own
      // .gitignore lists it): counted, a fresh checkout's first build and
      // every build after it would disagree with no input changed.
      /^android\/app\/src\/main\/res\/(xml|values)\/(?!config\.xml$)[^/]+\.xml$/,
    ],
  };

  /**
   * Directories never walked: build products and caches.
   */
  protected readonly skip =
    /(^|\/)(build|\.gradle|DerivedData|output|Pods|node_modules|\.idea)(\/|$)/;

  public async compute(opts: {
    root: string;
    platform: CapacitorPlatform;
    identity: Record<string, string>;
  }): Promise<NativeInputs & { published: Record<string, NativeInputs> }> {
    const inputs: Record<string, string> = {};

    for (const [key, value] of Object.entries(opts.identity)) {
      inputs[`identity:${key}`] = value;
    }

    for (const [name, version] of Object.entries(
      await this.nativePackages(opts.root, opts.platform),
    )) {
      inputs[`package:${name}`] = version;
    }

    for (const file of await this.nativeFiles(opts.root, opts.platform)) {
      inputs[`file:${file}`] = await this.hashNativeFile(opts.root, file);
    }

    return {
      fingerprint: this.hashInputs(inputs),
      inputs,
      published: await this.asPublished(opts.root, opts.platform, inputs),
    };
  }

  /**
   * The same project as each version of `publishedFiles` counted it: every
   * file as it is on disk, plugin paths included, and {@link OWN_PACKAGE} by
   * its version when the installed one still has that version's native files.
   */
  protected async asPublished(
    root: string,
    platform: CapacitorPlatform,
    inputs: Record<string, string>,
  ): Promise<Record<string, NativeInputs>> {
    const own = inputs[`package:${NativeFingerprint.OWN_PACKAGE}`];
    if (own === undefined) {
      return {};
    }
    const raw = { ...inputs };
    for (const file of NativeFingerprint.PATH_FILES) {
      if (raw[`file:${file}`] !== undefined) {
        raw[`file:${file}`] = await this.hashFile(this.fs.join(root, file));
      }
    }
    const published: Record<string, NativeInputs> = {};
    for (const [version, files] of Object.entries(this.publishedFiles)) {
      const as = {
        ...raw,
        [`package:${NativeFingerprint.OWN_PACKAGE}`]:
          own === files[platform] ? version : own,
      };
      published[version] = { fingerprint: this.hashInputs(as), inputs: as };
    }
    return published;
  }

  /**
   * SHA-256 over the inputs, sorted by key, one `key=value` per line.
   */
  public hashInputs(inputs: Record<string, string>): string {
    const canonical = Object.keys(inputs)
      .sort()
      .map((key) => `${key}=${inputs[key]}`)
      .join("\n");
    return createHash("sha256").update(canonical).digest("hex");
  }

  /**
   * SHA-256 of a file, or of a directory as the sorted list of its files'
   * relative paths and hashes (an iOS `.app` is a directory).
   */
  public async hashArtifact(path: string): Promise<string> {
    const stat = await this.fs.stat(path);
    if (!stat.isDirectory) {
      return this.hashFile(path);
    }
    // Windows lists with backslashes: one path form, so a hash agrees across
    // hosts.
    const entries = (await this.fs.ls(path, { recursive: true, hidden: true }))
      .map((it) => it.replaceAll("\\", "/"))
      .sort();
    const lines: string[] = [];
    for (const entry of entries) {
      const full = this.fs.join(path, entry);
      if (!(await this.fs.stat(full)).isDirectory) {
        lines.push(`${entry}:${await this.hashFile(full)}`);
      }
    }
    return createHash("sha256").update(lines.join("\n")).digest("hex");
  }

  protected async hashFile(path: string): Promise<string> {
    return createHash("sha256")
      .update(await this.fs.readFile(path))
      .digest("hex");
  }

  /**
   * SHA-256 of a project's native file, without the plugin folders in the two
   * files where `cap sync` writes them: the same plugin installed elsewhere is
   * the same binary.
   */
  protected async hashNativeFile(root: string, file: string): Promise<string> {
    const path = this.fs.join(root, file);
    if (file === NativeFingerprint.GRADLE_SETTINGS) {
      return this.hashText(
        (await this.fs.readTextFile(path)).replace(
          /new File\((['"]).*?\1\)/g,
          "new File()",
        ),
      );
    }
    if (file === NativeFingerprint.SPM_MANIFEST) {
      return this.hashText(
        (await this.fs.readTextFile(path)).replace(
          /\bpath:\s*"[^"]*"/g,
          'path: ""',
        ),
      );
    }
    return this.hashFile(path);
  }

  /**
   * SHA-256 of the files of {@link OWN_PACKAGE} the platform compiles, as the
   * sorted list of their paths and hashes.
   */
  protected async hashOwnPackage(
    dir: string,
    platform: CapacitorPlatform,
  ): Promise<string> {
    const files: string[] = [];
    if (await this.fs.exists(this.fs.join(dir, platform))) {
      const entries = await this.fs.ls(this.fs.join(dir, platform), {
        recursive: true,
      });
      files.push(
        ...entries.map((it) => `${platform}/${it.replaceAll("\\", "/")}`),
      );
    }
    if (await this.fs.exists(this.fs.join(dir, "Package.swift"))) {
      files.push("Package.swift");
    }
    const lines: string[] = [];
    for (const file of files.sort()) {
      const path = this.fs.join(dir, file);
      if (
        !this.ownFiles[platform].some((re) => re.test(file)) ||
        (await this.fs.stat(path)).isDirectory
      ) {
        continue;
      }
      lines.push(
        `${file}:${
          file === "Package.swift"
            ? this.hashText(
                this.withoutCapacitor(await this.fs.readTextFile(path)),
              )
            : await this.hashFile(path)
        }`,
      );
    }
    return `${NativeFingerprint.FILES_PREFIX}${this.hashText(lines.join("\n"))}`;
  }

  /**
   * A plugin's manifest without what `cap sync ios` rewrites in place, under
   * `node_modules` too: the Capacitor it depends on, whose version is an input
   * of its own, and the iOS version, raised to the app's.
   */
  protected withoutCapacitor(manifest: string): string {
    return manifest
      .replace(
        /\.package\([^)]*(?:ionic-team\/capacitor|"capacitor-ios")[^)]*\)/g,
        ".package()",
      )
      .replace(
        /(\.product\(\s*name:\s*"Capacitor",\s*package:\s*)"[^"]*"/g,
        '$1""',
      )
      .replace(/\.iOS\([^()]*\)/g, ".iOS()");
  }

  protected hashText(text: string): string {
    return createHash("sha256").update(text).digest("hex");
  }

  protected async nativeFiles(
    root: string,
    platform: CapacitorPlatform,
  ): Promise<string[]> {
    const dir = this.fs.join(root, platform);
    if (!(await this.fs.exists(dir))) {
      throw new AlephaError(
        `There is no ${platform}/ project. Run alepha capacitor init first.`,
      );
    }
    const entries = await this.fs.ls(dir, { recursive: true, hidden: true });
    // Windows lists with backslashes; the include patterns know `/` only.
    return entries
      .map((entry) => `${platform}/${entry.replaceAll("\\", "/")}`)
      .filter((file) => !this.skip.test(file))
      .filter((file) => this.includes[platform].some((re) => re.test(file)))
      .sort();
  }

  /**
   * The version of every native package this platform links, as installed,
   * and the hash of the native files of {@link OWN_PACKAGE}.
   */
  protected async nativePackages(
    root: string,
    platform: CapacitorPlatform,
  ): Promise<Record<string, string>> {
    const pkg = JSON.parse(
      await this.fs.readTextFile(this.fs.join(root, "package.json")),
    ) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    // Both, as Capacitor's CLI lists them: `cap sync` links a plugin wherever
    // the app declares it.
    const names = Object.keys({
      ...pkg.dependencies,
      ...pkg.devDependencies,
    });
    const versions: Record<string, string> = {};

    for (const name of names) {
      const installed = await this.readInstalled(root, name);
      if (!installed) {
        continue;
      }
      const isCore =
        name === "@capacitor/core" || name === `@capacitor/${platform}`;
      if (isCore || installed.capacitor !== undefined) {
        versions[name] =
          name === NativeFingerprint.OWN_PACKAGE
            ? await this.hashOwnPackage(installed.dir, platform)
            : String(installed.version);
      }
    }

    for (const name of ["@capacitor/core", `@capacitor/${platform}`]) {
      if (!versions[name]) {
        throw new AlephaError(
          `${name} is not installed. Run alepha capacitor init.`,
        );
      }
    }

    return versions;
  }

  /**
   * A package's installed `package.json`, found the way Node finds it: in
   * the nearest `node_modules` up from the project root, and its folder.
   */
  protected async readInstalled(
    root: string,
    name: string,
  ): Promise<
    { dir: string; version?: string; capacitor?: unknown } | undefined
  > {
    let dir = root;
    while (true) {
      const folder = this.fs.join(dir, "node_modules", name);
      const candidate = this.fs.join(folder, "package.json");
      if (await this.fs.exists(candidate)) {
        return {
          ...JSON.parse(await this.fs.readTextFile(candidate)),
          dir: folder,
        };
      }
      const parent = this.fs.join(dir, "..");
      if (parent === dir) {
        return undefined;
      }
      dir = parent;
    }
  }
}
