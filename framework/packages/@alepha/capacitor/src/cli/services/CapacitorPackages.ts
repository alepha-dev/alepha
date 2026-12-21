/**
 * The Capacitor packages a native app installs, pinned.
 *
 * One exact set, recorded here so every app `alepha capacitor init` touches
 * resolves the same native code: a floating range would let two machines
 * build two different binaries from one lockfile-less checkout. Capacitor 9
 * is the chosen major (the `SystemBars` edge-to-edge
 * fixes the native chrome relies on landed in 8.4.0). Checked on npm on 2026-12-14.
 */
export class CapacitorPackages {
  /**
   * Runtime dependencies of the app: the bridge, the two platforms and the
   * plugins `@alepha/capacitor/core` drives.
   */
  public readonly dependencies: Record<string, string> = {
    "@capacitor/core": "9.2.0",
    "@capacitor/ios": "9.2.0",
    "@capacitor/android": "9.2.0",
    "@capacitor/app": "9.0.2",
    "@capacitor/browser": "9.0.2",
    "@capacitor/device": "9.0.2",
    "@capacitor/filesystem": "9.0.0",
    "@capacitor/haptics": "9.0.0",
    "@capacitor/share": "9.0.2",
    "@capacitor/splash-screen": "9.0.2",
    "@aparajita/capacitor-secure-storage": "8.0.1",
  };

  /**
   * Development dependencies: the `cap` binary every command drives.
   */
  public readonly devDependencies: Record<string, string> = {
    "@capacitor/cli": "9.2.0",
  };

  /**
   * The command that runs the app's own `cap` binary through its package
   * manager, so the pinned CLI answers rather than whatever a global install
   * or `npx` would fetch.
   */
  public cap(pm: "yarn" | "npm" | "pnpm" | "bun", args: string): string {
    switch (pm) {
      case "yarn":
        return `yarn cap ${args}`;
      case "pnpm":
        return `pnpm exec cap ${args}`;
      case "bun":
        return `bunx cap ${args}`;
      default:
        return `npx --no-install cap ${args}`;
    }
  }

  /**
   * Argument-array form of {@link cap}, safe against shell interpolation when
   * any argument carries untrusted or space-containing values.
   */
  public capArgs(
    pm: "yarn" | "npm" | "pnpm" | "bun",
    args: string[],
  ): string[] {
    switch (pm) {
      case "yarn":
        return ["yarn", "cap", ...args];
      case "pnpm":
        return ["pnpm", "exec", "cap", ...args];
      case "bun":
        return ["bunx", "cap", ...args];
      default:
        return ["npx", "--no-install", "cap", ...args];
    }
  }
}
