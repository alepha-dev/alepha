export type MachineSystemId =
  | "ubuntu"
  | "debian"
  | "fedora"
  | "alpine"
  | "arch"
  | "redhat"
  | "centos"
  | "rocky"
  | "alma"
  | "macos"
  | "windows"
  | "linux";

export interface MachineSystemFacts {
  /**
   * The system as the machine's inventory names it: `PRETTY_NAME` of
   * `/etc/os-release` on Linux ("Ubuntu 24.04.1 LTS"), `macOS 15.1` on a Mac.
   */
  os?: string;
  /**
   * `process.platform` of the machine's Bay, known without an inventory.
   */
  platform?: string;
}

/**
 * Which system a machine runs, for its logo (#Q6745): the distribution its
 * inventory names, else its platform.
 */
export class MachineSystem {
  protected static readonly NAMED: ReadonlyArray<[RegExp, MachineSystemId]> = [
    [/^ubuntu\b/i, "ubuntu"],
    [/^debian\b/i, "debian"],
    [/^fedora\b/i, "fedora"],
    [/^alpine\b/i, "alpine"],
    [/^arch linux\b/i, "arch"],
    [/^red hat\b/i, "redhat"],
    [/^centos\b/i, "centos"],
    [/^rocky\b/i, "rocky"],
    [/^almalinux\b/i, "alma"],
    [/^(macos|mac os x)\b/i, "macos"],
    [/^windows\b/i, "windows"],
  ];

  protected static readonly PLATFORMS: Record<
    string,
    { id: MachineSystemId; name: string }
  > = {
    linux: { id: "linux", name: "Linux" },
    darwin: { id: "macos", name: "macOS" },
    win32: { id: "windows", name: "Windows" },
  };

  /**
   * The logo to draw and the name to say, or nothing when neither the
   * inventory nor the platform tells. A Linux with no logo of its own gets
   * Tux, under its full name.
   */
  public static of(
    facts: MachineSystemFacts,
  ): { id: MachineSystemId; name: string } | undefined {
    const os = facts.os?.trim();
    const platform = Object.hasOwn(this.PLATFORMS, facts.platform ?? "")
      ? this.PLATFORMS[facts.platform!]
      : undefined;
    if (!os) return platform;
    const id =
      this.NAMED.find(([pattern]) => pattern.test(os))?.[1] ??
      platform?.id ??
      (/linux/i.test(os) ? "linux" : undefined);
    return id && { id, name: os };
  }

  /**
   * What a platform is called: "Linux" for `linux`.
   */
  public static platformName(platform: string): string {
    return Object.hasOwn(this.PLATFORMS, platform)
      ? this.PLATFORMS[platform]!.name
      : platform;
  }
}
