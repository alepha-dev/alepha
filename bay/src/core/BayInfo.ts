import pkg from "../../package.json" with { type: "json" };

/**
 * What this Bay is: its version, the Bun it runs on, and the Bun range it
 * was tested on.
 *
 * Read from `package.json` at build time: the bundle inlines it, so the
 * published `dist/bay.js` answers with the version npm installed, and a
 * checkout answers with the one on `main` (which is not a released version:
 * the release stamps it on the runner).
 */
export class BayInfo {
  public readonly version: string = pkg.version;

  /**
   * The Bun range `engines.bun` declares. `bay doctor` fails outside it.
   */
  public readonly bunRange: string = pkg.engines.bun;

  /**
   * The exact Bun a release pins for installs (`bay.bun`): `install.sh` and
   * the self-upgrade install this one, never "the latest".
   */
  public readonly pinnedBun: string = pkg.bay.bun;

  public get bunVersion(): string {
    return Bun.version;
  }

  public get platform(): NodeJS.Platform {
    return process.platform;
  }

  public get arch(): string {
    return process.arch;
  }

  /**
   * Whether the running Bun satisfies `engines.bun`.
   */
  public bunInRange(version: string = this.bunVersion): boolean {
    return Bun.semver.satisfies(version, this.bunRange);
  }

  public toJSON() {
    return {
      version: this.version,
      bun: this.bunVersion,
      pinnedBun: this.pinnedBun,
      platform: this.platform,
      arch: this.arch,
    };
  }
}
