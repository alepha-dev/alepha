import { $inject, AlephaError } from "alepha";
import { FileSystemProvider } from "alepha/system";

import type { CapacitorPlatform } from "../atoms/capacitorOptions.ts";
import { CapacitorProject } from "./CapacitorProject.ts";

/**
 * What must never reach a binary built for anyone but the developer who ran
 * `alepha capacitor dev`.
 *
 * A development run points the WebView at a server (`server.url`) and opens
 * the transport to plain HTTP on the LAN (iOS App Transport Security
 * exceptions, Android cleartext). Both are restored when the run ends; a run
 * that crashed leaves them behind, and a build that shipped them would load
 * its pages from a laptop that no longer exists, or accept cleartext from
 * anyone. The journal alone would not stop them: `.capacitor-dev.json` is
 * gitignored while the native projects are checked in, so a run's edit that
 * gets committed reaches CI with no journal beside it. The guard reads every
 * place a run writes them:
 *
 * - `server.url` in the generated `capacitor.config.ts` and in each native
 *   project's copied `capacitor.config.json`;
 * - `NSAllowsArbitraryLoads`, `NSExceptionDomains` or
 *   `NSAllowsLocalNetworking` in `Info.plist`;
 * - `usesCleartextTraffic="true"` in the Android manifest, or the local network
 *   permission Capacitor marks as its own, and cleartext or
 *   user-installed certificate authorities in the `base-config` or a
 *   `domain-config` of the network security config the manifest names.
 *
 * `NSAllowsLocalNetworking` is also how an app reaches devices on the LAN, and
 * in `Info.plist` residue and intent read the same. The app declares its intent
 * with `capacitor({ iosLocalNetworking: true })`, in a file no run writes.
 *
 * A `debug-overrides` block is allowed: Android applies it to debuggable
 * builds only, which is how a phone trusts a local development certificate
 * authority without a release ever doing so. A missing native project is not
 * a finding; a present file that cannot be read is.
 */
export class NativeGuard {
  protected readonly fs = $inject(FileSystemProvider);
  protected readonly project = $inject(CapacitorProject);

  /**
   * Every development residue found, as one line each naming the file, the
   * problem and the fix.
   */
  public async inspect(
    root: string,
    platforms: CapacitorPlatform[],
    opts: { copiedConfigs?: boolean } = {},
  ): Promise<string[]> {
    const copied = opts.copiedConfigs ?? true;
    const findings: string[] = [];

    await this.inspectSourceConfig(root, findings);

    if (await this.fs.exists(this.fs.join(root, ".capacitor-dev.json"))) {
      findings.push(
        ".capacitor-dev.json: an interrupted alepha capacitor dev left native files changed. Run alepha capacitor dev --restore.",
      );
    }

    if (platforms.includes("ios")) {
      if (copied) {
        await this.inspectCopiedConfig(
          root,
          "ios/App/App/capacitor.config.json",
          findings,
        );
      }
      await this.inspectInfoPlist(root, findings);
    }

    if (platforms.includes("android")) {
      if (copied) {
        await this.inspectCopiedConfig(
          root,
          "android/app/src/main/assets/capacitor.config.json",
          findings,
        );
      }
      await this.inspectAndroid(root, findings);
    }

    return findings;
  }

  /**
   * Refuse when anything was found.
   *
   * `when` says which moment of the command found it, because the advice
   * differs: before a sync, `alepha capacitor sync` is the recovery; after
   * one, the residue lives in a source file sync does not own.
   *
   * Before the sync, the copied `capacitor.config.json` files are not looked
   * at: the sync about to run rewrites them, and the check after it still
   * covers them. Refusing them sent the user to run by hand the very step the
   * build runs next. Everything a sync does not rewrite is still refused.
   */
  public async assertClean(
    root: string,
    platforms: CapacitorPlatform[],
    when: "before sync" | "after sync",
  ): Promise<void> {
    const findings = await this.inspect(root, platforms, {
      copiedConfigs: when === "after sync",
    });
    if (findings.length === 0) {
      return;
    }

    const advice =
      when === "before sync"
        ? "These come from an interrupted `alepha capacitor dev` run. `alepha capacitor sync` rewrites the copied configs; remove the rest by hand, then build again."
        : "They are in files `cap sync` does not rewrite. Remove them by hand, then build again.";

    throw new AlephaError(
      `Refusing to build: development settings would ship in the app (${when}).\n${findings
        .map((finding) => `- ${finding}`)
        .join("\n")}\n${advice}`,
    );
  }

  protected async inspectSourceConfig(
    root: string,
    findings: string[],
  ): Promise<void> {
    const path = this.project.configPath(root);
    if (!(await this.fs.exists(path))) {
      return;
    }
    const content = await this.fs.readTextFile(path);
    if (/\bserver\s*:\s*\{[^}]*\burl\s*:/s.test(content)) {
      findings.push(
        "capacitor.config.ts sets server.url: delete it there and from capacitor({ config }).",
      );
    }
  }

  protected async inspectCopiedConfig(
    root: string,
    relative: string,
    findings: string[],
  ): Promise<void> {
    const path = this.fs.join(root, relative);
    if (!(await this.fs.exists(path))) {
      return;
    }

    let config: { server?: { url?: unknown; cleartext?: unknown } };
    try {
      config = JSON.parse(await this.fs.readTextFile(path));
    } catch {
      throw new AlephaError(
        `${relative} is not valid JSON. Run alepha capacitor sync to rewrite it.`,
      );
    }

    if (config.server?.url !== undefined) {
      findings.push(
        `${relative} points the WebView at ${JSON.stringify(config.server.url)}: run alepha capacitor sync.`,
      );
    }
    if (config.server?.cleartext === true) {
      findings.push(`${relative} allows cleartext: run alepha capacitor sync.`);
    }
  }

  protected async inspectInfoPlist(
    root: string,
    findings: string[],
  ): Promise<void> {
    const path = this.project.infoPlistPath(root);
    if (!(await this.fs.exists(path))) {
      return;
    }
    const plist = await this.fs.readTextFile(path);

    if (/<key>NSAllowsArbitraryLoads<\/key>\s*<true\s*\/>/.test(plist)) {
      findings.push(
        "ios/App/App/Info.plist sets NSAllowsArbitraryLoads: remove it from NSAppTransportSecurity.",
      );
    }
    if (plist.includes("<key>NSExceptionDomains</key>")) {
      findings.push(
        "ios/App/App/Info.plist has NSExceptionDomains: remove them from NSAppTransportSecurity.",
      );
    }
    if (
      !this.project.declaresLocalNetworking() &&
      /<key>NSAllowsLocalNetworking<\/key>\s*<true\s*\/>/.test(plist)
    ) {
      findings.push(
        "ios/App/App/Info.plist sets NSAllowsLocalNetworking: remove it from NSAppTransportSecurity, or set capacitor({ iosLocalNetworking: true }) if the app talks to devices on the local network.",
      );
    }
  }

  protected async inspectAndroid(
    root: string,
    findings: string[],
  ): Promise<void> {
    const manifestPath = this.project.androidManifestPath(root);
    if (await this.fs.exists(manifestPath)) {
      const manifest = await this.fs.readTextFile(manifestPath);
      if (/android:usesCleartextTraffic\s*=\s*"true"/.test(manifest)) {
        findings.push(
          'android/app/src/main/AndroidManifest.xml sets usesCleartextTraffic="true": remove the attribute.',
        );
      }
      // Only under Capacitor's marker: an app may declare it on purpose.
      if (/<!--\s*capacitor:local-network\s*-->/.test(manifest)) {
        findings.push(
          "android/app/src/main/AndroidManifest.xml declares ACCESS_LOCAL_NETWORK for live reload: remove the permission and its capacitor:local-network comment.",
        );
      }
    }

    const file = await this.project.androidNetworkSecurityConfig(root);
    if (!file) {
      return;
    }
    const nscPath = this.fs.join(root, file);
    if (!(await this.fs.exists(nscPath))) {
      return;
    }

    // Only what applies to a release: `debug-overrides` is cut out first.
    const nsc = (await this.fs.readTextFile(nscPath)).replace(
      /<debug-overrides[\s\S]*?<\/debug-overrides>/g,
      "",
    );

    if (
      /<(base|domain)-config[^>]*cleartextTrafficPermitted\s*=\s*"true"/.test(
        nsc,
      )
    ) {
      findings.push(
        `${file} permits cleartext outside debug-overrides: remove cleartextTrafficPermitted="true".`,
      );
    }
    if (
      /<(base|domain)-config[\s\S]*?<certificates\s+src\s*=\s*"user"/.test(nsc)
    ) {
      findings.push(
        `${file} trusts user-installed certificate authorities outside debug-overrides: move <certificates src="user"/> into <debug-overrides>.`,
      );
    }
  }
}
