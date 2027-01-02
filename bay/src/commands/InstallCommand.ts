import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { $env, $inject, AlephaError, z } from "alepha";
import { $command } from "alepha/command";
import { ShellProvider } from "alepha/system";

import { ConfigStore } from "../config/ConfigStore.ts";
import { ControlClient } from "../control/ControlClient.ts";
import { ControlServer } from "../control/ControlServer.ts";
import { BayInfo } from "../core/BayInfo.ts";
import { BayOutput } from "../core/BayOutput.ts";
import { type BayPathSet, BayPaths } from "../core/BayPaths.ts";
import { ServiceManager } from "../core/ServiceManager.ts";
import { userFlag } from "../helpers/flags.ts";
import { BunInstaller } from "../upgrade/BunInstaller.ts";
import { InstallLayout } from "../upgrade/InstallLayout.ts";
import { RestartWatch } from "../upgrade/RestartWatch.ts";
import { ServiceFiles } from "../upgrade/ServiceFiles.ts";
import { VersionInstaller } from "../upgrade/VersionInstaller.ts";

/**
 * `bay install` and `bay upgrade`.
 *
 * `bay install` is what `install.sh` runs once it has a Bun: the same
 * install path as a self-upgrade (registry, provenance, pinned Bun, exact
 * version), then the links, the shim, the `bay-control` group, and the
 * service. Re-run on a machine whose Bay is running, it asks that Bay to
 * upgrade itself instead (a handoff, no dropped connection). It never
 * rewrites `config.json`: it only sets `lore:url` and `lore:token` when
 * `LORE_URL` and `LORE_TOKEN` are given, and the ingress when
 * `BAY_INGRESS=caddy` is (with `BAY_ACME_EMAIL`, and `BAY_ACME_CA` for a
 * first run on a staging CA).
 *
 * `bay upgrade <x.y.z>` asks the running Bay to upgrade, as Lore's
 * `upgrade` command does.
 */
export class InstallCommand {
  protected readonly paths = $inject(BayPaths);
  protected readonly layout = $inject(InstallLayout);
  protected readonly installer = $inject(VersionInstaller);
  protected readonly buns = $inject(BunInstaller);
  protected readonly files = $inject(ServiceFiles);
  protected readonly services = $inject(ServiceManager);
  protected readonly watch = $inject(RestartWatch);
  protected readonly config = $inject(ConfigStore);
  protected readonly control = $inject(ControlClient);
  protected readonly info = $inject(BayInfo);
  protected readonly out = $inject(BayOutput);
  protected readonly shell = $inject(ShellProvider);
  protected readonly env = $env(
    z.object({
      BAY_INGRESS: z.text().optional(),
      BAY_ACME_EMAIL: z.text().optional(),
      BAY_ACME_CA: z.text().optional(),
      LORE_ESTATE_SECRET: z.text().optional(),
      LORE_URL: z.text().optional(),
      LORE_TOKEN: z.text().optional(),
    }),
  );

  public readonly install = $command({
    name: "install",
    description:
      "Install a Bay version from npm, with its Bun, its shim and its service",
    flags: z.object({
      user: userFlag("Install the user-mode Bay, even as root"),
      version: z
        .text({ description: "The exact version, x.y.z (default: latest)" })
        .optional(),
      skipService: z
        .boolean()
        .describe("Write no service unit and start nothing")
        .optional(),
    }),
    handler: async ({ flags }) => {
      const paths = this.paths.resolve(flags.user);
      await this.run(paths, flags.version, flags.skipService === true);
    },
  });

  public readonly upgrade = $command({
    name: "upgrade",
    description: "Upgrade the running Bay to a version (x.y.z)",
    flags: z.object({
      user: userFlag("Install the user-mode Bay, even as root"),
    }),
    args: z.text({ title: "version", description: "The exact version, x.y.z" }),
    handler: async ({ args, flags }) => {
      const paths = this.paths.resolve(flags.user);
      if (!(await this.control.alive(paths.socket))) {
        throw new AlephaError(
          `No Bay runs here (${paths.socket}): install a version with bay install --version ${args}`,
        );
      }
      const answer = await this.control.request(
        paths.socket,
        "POST",
        "/v1/upgrade",
        { version: args },
        5 * 60_000,
      );
      this.out.line(
        answer.outcome === "current"
          ? `Bay ${args} already runs`
          : `Bay is moving to ${args} (${answer.outcome})`,
      );
      if (answer.warning) this.out.line(answer.warning);
    },
  });

  /**
   * What an upgrade under launchd leaves behind to undo it (#Q6585). Run by
   * Bay itself, never by hand.
   */
  public readonly upgradeWatch = $command({
    name: RestartWatch.COMMAND,
    hide: true,
    description:
      "Go back to a version when the one replacing it does not serve",
    flags: z.object({
      user: userFlag("The user-mode Bay, even as root"),
      from: z.text(),
      fromBun: z.text(),
      to: z.text(),
    }),
    handler: async ({ flags }) => {
      await this.watch.run(
        this.paths.resolve(flags.user),
        { version: flags.from, bun: flags.fromBun },
        flags.to,
      );
    },
  });

  /**
   * `BAY_INGRESS=caddy`: a Bay with no Lore link gets public HTTPS at
   * install, Caddy on :80/:443 with ACME. Cloudflare is never set here: its
   * tunnel is created by Lore through a Cloudflare Account.
   */
  protected async applyIngress(paths: BayPathSet): Promise<void> {
    const mode = this.env.BAY_INGRESS;
    if (!mode) return;
    if (mode === "cloudflare") {
      throw new AlephaError(
        "BAY_INGRESS=cloudflare: a tunnel is created by Lore through a Cloudflare Account. Link the machine (LORE_URL, LORE_TOKEN), then set its ingress in Lore; or use BAY_INGRESS=caddy",
      );
    }
    if (mode !== "caddy" && mode !== "none") {
      throw new AlephaError(`BAY_INGRESS: "${mode}" is not caddy or none`);
    }
    if (mode === "caddy") {
      const email = this.env.BAY_ACME_EMAIL;
      if (!email && !this.config.current.apps.ingress.caddy.acmeEmail) {
        throw new AlephaError(
          "BAY_INGRESS=caddy needs BAY_ACME_EMAIL, the address the certificate authority writes to",
        );
      }
      if (email)
        await this.config.set(
          paths.config,
          "apps:ingress:caddy:acmeEmail",
          email,
        );
      if (this.env.BAY_ACME_CA)
        await this.config.set(
          paths.config,
          "apps:ingress:caddy:acmeCa",
          this.env.BAY_ACME_CA,
        );
    }
    await this.config.set(paths.config, "apps:ingress:mode", mode);
  }

  protected async run(
    paths: BayPathSet,
    wanted: string | undefined,
    skipService: boolean,
  ): Promise<void> {
    if (this.env.LORE_ESTATE_SECRET) {
      throw new AlephaError(
        "LORE_ESTATE_SECRET is the Go Bay's enrolment secret: this Bay takes a machine token instead. Create one in Lore (Settings, Machines) and pass LORE_TOKEN.",
      );
    }
    // Refuses a platform Bun has no build for, before anything is written.
    this.buns.asset();

    const install = this.layout.resolve(paths.mode);
    const goBay = this.files.goBay(paths.mode, install);
    if (goBay) {
      throw new AlephaError(
        `A Go Bay is installed here: ${goBay}. Remove it first, then run the installer again:\n${this.files.goBayRemoval(paths.mode, install)}`,
      );
    }

    await this.config.load(paths.config);
    if (this.env.LORE_URL) {
      await this.config.set(paths.config, "lore:url", this.env.LORE_URL);
    }
    if (this.env.LORE_TOKEN) {
      await this.config.set(paths.config, "lore:token", this.env.LORE_TOKEN);
    }
    await this.applyIngress(paths);
    await this.config.reload();

    const version = wanted ?? (await this.latest());
    if (!VersionInstaller.BAY_VERSION.test(version)) {
      throw new AlephaError(`"${version}" is not an exact x.y.z version`);
    }

    // A Bay already serving here upgrades itself: same path as from Lore.
    if (await this.control.alive(paths.socket)) {
      const answer = await this.control.request(
        paths.socket,
        "POST",
        "/v1/upgrade",
        { version },
        5 * 60_000,
      );
      this.out.line(
        answer.outcome === "current"
          ? `Bay ${version} already runs`
          : `The running Bay is moving to ${version} (${answer.outcome})`,
      );
      if (answer.warning) this.out.line(answer.warning);
      return;
    }

    const previous = await this.layout.active(install);
    const target = await this.installer.install(install, version);
    await this.layout.activate(install, version, target.bun);
    await mkdir(dirname(install.shim), { recursive: true });
    await writeFile(install.shim, this.layout.shimScript(install));
    await chmod(install.shim, 0o755);
    await this.installer.prune(install, [version, previous]);
    this.out.line(
      `Bay ${version} installed (Bun ${target.bun}), ${install.shim}`,
    );

    if (paths.mode === "system" && process.platform === "linux") {
      await this.ensureGroup();
    }
    if (!skipService) {
      await this.service(paths, install);
    }
    this.ingressHint();
    this.out.line(
      "Check the machine with bay doctor; Bay's guides for this version: bay docs",
    );
  }

  /**
   * How a Bay with no Lore link and no `BAY_INGRESS` gets public HTTPS.
   * Printed once the install succeeded, never before a refusal, and only
   * where the ingress can run: apps and their ingress are Linux only, so a
   * Mac is never told to set up Caddy (#Q5260).
   */
  protected ingressHint(): void {
    if (this.env.BAY_INGRESS) return;
    if (this.env.LORE_URL || this.config.current.lore.url) return;
    if (this.config.platform !== "linux") return;
    this.out.line(
      "No Lore link: for public HTTPS on :80/:443, run the installer again with BAY_INGRESS=caddy BAY_ACME_EMAIL=<you@example.com>, or: bay set apps:ingress:mode caddy",
    );
  }

  protected async latest(): Promise<string> {
    const version = await this.installer.tagged("latest");
    if (!version) {
      throw new AlephaError(
        `${this.installer.registry()} has no latest ${InstallLayout.BAY_PACKAGE}`,
      );
    }
    return version;
  }

  protected async ensureGroup(): Promise<void> {
    const groups = await readFile("/etc/group", "utf8").catch(() => "");
    if (
      groups
        .split("\n")
        .some((line) => line.startsWith(`${ControlServer.GROUP}:`))
    ) {
      return;
    }
    try {
      await this.shell.run(["groupadd", "--system", ControlServer.GROUP]);
    } catch {
      throw new AlephaError(`groupadd ${ControlServer.GROUP} failed`);
    }
    this.out.line(
      `Group ${ControlServer.GROUP} created: add a deploy user to it to reach the control socket`,
    );
  }

  protected async service(
    paths: BayPathSet,
    install: ReturnType<InstallLayout["resolve"]>,
  ): Promise<void> {
    const supervisor = this.services.supervisor();
    if (supervisor === "none") {
      this.out.line(
        `No supervisor here: run Bay with ${install.shim} start --foreground${paths.mode === "user" ? " --user" : ""}`,
      );
      return;
    }
    const unit = this.services.unitPath(paths.mode);
    const text =
      supervisor === "launchd"
        ? this.files.launchAgent(install, paths)
        : this.files.systemdUnit(install, paths);
    const current = existsSync(unit) ? await readFile(unit, "utf8") : undefined;
    if (
      current === undefined ||
      current.includes(ServiceFiles.SERVICE_MARKER)
    ) {
      await mkdir(dirname(unit), { recursive: true });
      await writeFile(unit, text);
    }

    if (supervisor === "launchd") {
      const domain = `gui/${process.getuid?.() ?? 0}`;
      // bootout fails when it is not loaded, which is fine.
      await this.shell
        .capture([
          "launchctl",
          "bootout",
          `${domain}/${this.services.launchdLabel}`,
        ])
        .catch(() => {});
      await this.services.run({
        cmd: ["launchctl", "bootstrap", domain, unit],
      });
    } else {
      const scope = paths.mode === "user" ? ["--user"] : [];
      await this.services.run({
        cmd: ["systemctl", ...scope, "daemon-reload"],
      });
      await this.services.run({
        cmd: ["systemctl", ...scope, "enable", "--now", ServiceManager.UNIT],
      });
    }
    this.out.line(`Bay service started (${unit})`);
  }
}
