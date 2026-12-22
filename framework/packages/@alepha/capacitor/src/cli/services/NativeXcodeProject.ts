import { AlephaError } from "alepha";

/**
 * Narrow text edits to `ios/App/App.xcodeproj/project.pbxproj`, for the `App`
 * target Capacitor's template creates (Swift Package Manager or CocoaPods).
 *
 * A file on disk means nothing to Xcode until the project names it. Each edit
 * adds only the entries that are missing, so a file already added in Xcode is
 * left as Xcode wrote it, and a second run changes nothing. A project whose
 * structure is not recognised is refused rather than guessed at.
 */
export class NativeXcodeProject {
  /**
   * Signs the `App` target with `path`, relative to `ios/App`, in every build
   * configuration that names no entitlements of its own.
   */
  public setEntitlements(pbxproj: string, path: string): string {
    const list = this.reference(
      this.object(pbxproj, this.targetId(pbxproj)),
      "buildConfigurationList",
    );
    const configurations = this.list(
      this.object(pbxproj, list),
      "buildConfigurations",
    );

    let next = pbxproj;
    for (const id of configurations) {
      const configuration = this.object(next, id);
      // Also a value set for one SDK only: "CODE_SIGN_ENTITLEMENTS[sdk=...]".
      if (/^\s*"?CODE_SIGN_ENTITLEMENTS\b/m.test(configuration)) continue;
      // Before the first setting that sorts after it, as Xcode orders them.
      const settings = /(buildSettings = \{\n)([\s\S]*?)(\n\t\t\t\};)/;
      if (!settings.test(configuration)) {
        throw this.unrecognised("a build configuration has no buildSettings");
      }
      const updated = configuration.replace(
        settings,
        (_, open: string, body: string, close: string) => {
          const line = `\t\t\t\tCODE_SIGN_ENTITLEMENTS = ${this.quote(path)};`;
          const lines = body.split("\n");
          const at = lines.findIndex((it) => {
            const key = /^\t{4}"?([A-Z]\w*)/.exec(it)?.[1];
            return key !== undefined && key > "CODE_SIGN_ENTITLEMENTS";
          });
          lines.splice(at === -1 ? lines.length : at, 0, line);
          return `${open}${lines.join("\n")}${close}`;
        },
      );
      next = next.replace(configuration, () => updated);
    }
    return next;
  }

  /**
   * The entitlements files the `App` target's configurations name.
   */
  public entitlements(pbxproj: string): string[] {
    const list = this.reference(
      this.object(pbxproj, this.targetId(pbxproj)),
      "buildConfigurationList",
    );
    const paths = this.list(
      this.object(pbxproj, list),
      "buildConfigurations",
    ).flatMap((id) =>
      this.object(pbxproj, id)
        .split("\n")
        .filter((line) => /^\s*"?CODE_SIGN_ENTITLEMENTS\b/.test(line))
        .map((line) => line.slice(line.lastIndexOf(" = ") + 3))
        .map((value) => value.replace(/^"|"?;\s*$/g, "")),
    );
    return [...new Set(paths)];
  }

  /**
   * Puts `name`, a plist in `ios/App/App`, in the `App` group and in the
   * target's resources, which is what copies it into the app's bundle.
   */
  public addPlistResource(pbxproj: string, name: string): string {
    // Xcode 16's synchronized folder takes every file it holds by itself.
    const synchronized =
      /isa = PBXFileSystemSynchronizedRootGroup;[^}]*?\bpath = "?App"?;/;
    if (synchronized.test(pbxproj)) return pbxproj;

    const phaseId = this.list(
      this.object(pbxproj, this.targetId(pbxproj)),
      "buildPhases",
    ).find((id) =>
      this.object(pbxproj, id).includes("isa = PBXResourcesBuildPhase;"),
    );
    if (!phaseId) {
      throw this.unrecognised("the App target has no resources phase");
    }

    let next = pbxproj;
    let fileId = this.fileReference(next, name);
    if (!fileId) {
      fileId = this.newId(next, "A1E9");
      next = this.append(
        next,
        "PBXFileReference",
        `\t\t${fileId} /* ${name} */ = {isa = PBXFileReference; fileEncoding = 4; lastKnownFileType = text.plist.xml; path = ${this.quote(name)}; sourceTree = "<group>"; };`,
      );
      next = this.addToList(
        next,
        this.appGroupId(next),
        "children",
        `${fileId} /* ${name} */`,
      );
    }

    const inPhase = this.list(this.object(next, phaseId), "files").some((id) =>
      this.object(next, id).includes(`fileRef = ${fileId} `),
    );
    if (inPhase) return next;

    const buildId = this.newId(next, "A1EA");
    next = this.append(
      next,
      "PBXBuildFile",
      `\t\t${buildId} /* ${name} in Resources */ = {isa = PBXBuildFile; fileRef = ${fileId} /* ${name} */; };`,
    );
    return this.addToList(
      next,
      phaseId,
      "files",
      `${buildId} /* ${name} in Resources */`,
    );
  }

  /**
   * Takes out what {@link addPlistResource} added for `name`: Xcode refuses to
   * build a target whose resource is not on disk. An entry added in Xcode is
   * the user's, and stays.
   */
  public removePlistResource(pbxproj: string, name: string): string {
    return pbxproj
      .split("\n")
      .filter(
        (line) => !(/^\s*A1E[9A]0{16}/.test(line) && line.includes(`${name} `)),
      )
      .join("\n");
  }

  /**
   * The one application target. An extension or a test target has another
   * product type, and is never touched.
   */
  protected targetId(pbxproj: string): string {
    const ids = [
      ...pbxproj.matchAll(
        /^\t\t([0-9A-F]{24}) (?:\/\* .* \*\/ )?= \{\n\t\t\tisa = PBXNativeTarget;/gm,
      ),
    ]
      .map((match) => match[1])
      .filter((id) =>
        this.object(pbxproj, id).includes(
          'productType = "com.apple.product-type.application";',
        ),
      );
    if (ids.length !== 1) {
      throw this.unrecognised(`it has ${ids.length} application targets`);
    }
    return ids[0];
  }

  /**
   * The group of `ios/App/App`: the one listing the app's `Info.plist`.
   */
  protected appGroupId(pbxproj: string): string {
    const match =
      /^\t\t([0-9A-F]{24}) (?:\/\* .* \*\/ )?= \{\n\t\t\tisa = PBXGroup;(?:(?!\n\t\t\};)[\s\S])*?\n\t\t\tpath = "?App"?;/m.exec(
        pbxproj,
      );
    if (!match) throw this.unrecognised("it has no App group");
    return match[1];
  }

  protected fileReference(pbxproj: string, name: string): string | undefined {
    for (const match of pbxproj.matchAll(
      /^\t\t([0-9A-F]{24}) .*isa = PBXFileReference;.*?\bpath = ("[^"]*"|[^;]+);/gm,
    )) {
      const path = match[2].replace(/^"|"$/g, "");
      if (path === name || path.endsWith(`/${name}`)) return match[1];
    }
    return undefined;
  }

  /**
   * One object's text, its opening line included.
   */
  protected object(pbxproj: string, id: string): string {
    const match = new RegExp(
      `^\\t\\t${id} (?:/\\* .* \\*/ )?= \\{(?:.*\\};$|[\\s\\S]*?\\n\\t\\t\\};)`,
      "m",
    ).exec(pbxproj);
    if (!match) throw this.unrecognised(`it has no object ${id}`);
    return match[0];
  }

  protected reference(object: string, key: string): string {
    const match = new RegExp(`\\b${key} = ([0-9A-F]{24})`).exec(object);
    if (!match) throw this.unrecognised(`an object has no ${key}`);
    return match[1];
  }

  protected list(object: string, key: string): string[] {
    const match = new RegExp(
      `\\b${key} = \\(([\\s\\S]*?)\\n\\t\\t\\t\\);`,
    ).exec(object);
    if (!match) throw this.unrecognised(`an object has no ${key}`);
    return [...match[1].matchAll(/^\s*([0-9A-F]{24})\b/gm)].map((it) => it[1]);
  }

  protected addToList(
    pbxproj: string,
    id: string,
    key: string,
    entry: string,
  ): string {
    const object = this.object(pbxproj, id);
    const updated = object.replace(
      new RegExp(`(\\b${key} = \\([\\s\\S]*?)(\\n\\t\\t\\t\\);)`),
      (_, head: string, tail: string) => `${head}\n\t\t\t\t${entry},${tail}`,
    );
    return pbxproj.replace(object, () => updated);
  }

  protected append(pbxproj: string, section: string, line: string): string {
    const end = `/* End ${section} section */`;
    if (!pbxproj.includes(end)) {
      throw this.unrecognised(`it has no ${section} section`);
    }
    return pbxproj.replace(end, () => `${line}\n${end}`);
  }

  /**
   * An object id that is the same on every machine, so two developers who
   * sync do not write two projects.
   */
  protected newId(pbxproj: string, prefix: string): string {
    for (let index = 1; ; index++) {
      const id = `${prefix}${index.toString(16).toUpperCase().padStart(20, "0")}`;
      if (!pbxproj.includes(id)) return id;
    }
  }

  protected quote(value: string): string {
    return /^[\w./]+$/.test(value) ? value : `"${value}"`;
  }

  protected unrecognised(reason: string): AlephaError {
    return new AlephaError(
      `ios/App/App.xcodeproj/project.pbxproj does not look like the project cap add ios creates: ${reason}.`,
    );
  }
}
