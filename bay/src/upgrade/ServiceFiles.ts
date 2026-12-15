import { existsSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { $inject } from "alepha";
import { $logger } from "alepha/logger";

import type { BayMode, BayPathSet } from "../core/BayPaths.ts";
import { ServiceManager } from "../core/ServiceManager.ts";
import { BayDaemon } from "../daemon/BayDaemon.ts";
import type { InstallPaths } from "./InstallLayout.ts";

/**
 * The first line of every unit and LaunchAgent the installer writes: how a
 * re-run knows the file is its own (and may rewrite it), and how a Go Bay's
 * file, which never carries it, is told apart.
 */
export const SERVICE_MARKER = "Written by bay install";

/**
 * The supervisor files `bay install` writes, and the check that refuses to
 * install over a Go Bay.
 *
 * The systemd unit runs the shim (never `bunx`) and carries `PIDFile=`, so
 * that when an upgrade hands over, systemd follows the new process instead
 * of restarting the service.
 *
 * It also carries what keeps one job's memory from taking Bay down (#Q5210):
 * `OOMPolicy=continue`, so a process the kernel OOM-kills dies alone instead
 * of systemd stopping the whole unit, and `Delegate=yes`, so Bay may give
 * each agent job a cgroup of its own with a memory cap (`JobCgroups`). A
 * unit an older Bay wrote gets both lines when a newer one starts under it
 * ({@link ServiceFiles.refresh}), so an upgrade brings them to every host.
 */
export class ServiceFiles {
  protected readonly log = $logger();
  protected readonly services = $inject(ServiceManager);
  protected readonly daemon = $inject(BayDaemon);

  /**
   * The `[Service]` lines every unit Bay writes carries, and that
   * {@link refresh} adds to a unit written before them.
   */
  public static readonly REQUIRED_SERVICE_LINES = [
    "OOMPolicy=continue",
    "Delegate=yes",
  ];

  constructor() {
    this.daemon.register({
      name: "service-unit",
      start: ({ paths }) => this.refresh(paths),
      stop: () => {},
    });
  }

  public systemdUnit(install: InstallPaths, paths: BayPathSet): string {
    const user = paths.mode === "user";
    return [
      `# ${SERVICE_MARKER}. \`bay install\` rewrites it; edit a drop-in instead.`,
      "[Unit]",
      "Description=Bay, the Alepha machine agent",
      "After=network-online.target docker.service",
      "Wants=network-online.target",
      "",
      "[Service]",
      "Type=simple",
      "Restart=always",
      "RestartSec=2",
      ...(user ? [] : ["RuntimeDirectory=bay", "RuntimeDirectoryMode=0755"]),
      `PIDFile=${paths.pidFile}`,
      `ExecStart=${install.shim} start --foreground${user ? " --user" : ""}`,
      "KillMode=mixed",
      "TimeoutStopSec=60",
      ...ServiceFiles.REQUIRED_SERVICE_LINES,
      "",
      "[Install]",
      `WantedBy=${user ? "default.target" : "multi-user.target"}`,
      "",
    ].join("\n");
  }

  /**
   * `text`, a unit `bay install` wrote, with the `[Service]` lines it lacks
   * added at the end of that section; undefined when it has them all. Never
   * a rewrite from scratch: the unit's `ExecStart` may name a shim the
   * installer was told to put elsewhere (`BAY_SHIM`).
   */
  public static withRequiredLines(text: string): string | undefined {
    const lines = text.split("\n");
    const start = lines.findIndex((line) => line.trim() === "[Service]");
    if (start < 0) return undefined;
    let end = lines.findIndex(
      (line, index) => index > start && line.trim().startsWith("["),
    );
    if (end < 0) end = lines.length;
    const section = lines.slice(start + 1, end).map((line) => line.trim());
    const missing = ServiceFiles.REQUIRED_SERVICE_LINES.filter((wanted) => {
      const key = wanted.split("=")[0];
      return !section.some((line) => line.startsWith(`${key}=`));
    });
    if (missing.length === 0) return undefined;
    // After the section's last line, before the blank lines that close it.
    let at = end;
    while (at > start + 1 && lines[at - 1]!.trim() === "") at--;
    lines.splice(at, 0, ...missing);
    return lines.join("\n");
  }

  /**
   * Adds the required `[Service]` lines to the unit this Bay runs under,
   * when `bay install` wrote it and an older Bay's install left them out:
   * what an upgrade does for hosts installed before them. Only a Bay that
   * systemd started (`INVOCATION_ID`) touches its unit; a failure is logged,
   * never fatal. `OOMPolicy` holds from the reload; `Delegate` from the
   * unit's next restart.
   */
  public async refresh(paths: BayPathSet): Promise<void> {
    if (this.services.supervisor() !== "systemd") return;
    if (!process.env.INVOCATION_ID) return;
    const unit = this.services.unitPath(paths.mode);
    try {
      if (!existsSync(unit)) return;
      const text = readFileSync(unit, "utf8");
      if (!text.includes(SERVICE_MARKER)) return;
      const next = ServiceFiles.withRequiredLines(text);
      if (next === undefined) return;
      await writeFile(unit, next);
      const scope = paths.mode === "user" ? ["--user"] : [];
      await this.services.run({
        cmd: ["systemctl", ...scope, "daemon-reload"],
      });
      this.log.info(
        `${unit} now carries ${ServiceFiles.REQUIRED_SERVICE_LINES.join(" and ")}; Delegate takes effect at the service's next restart`,
      );
    } catch (error) {
      this.log.warn("Could not bring the service unit up to date", {
        unit,
        error,
      });
    }
  }

  public launchAgent(install: InstallPaths, paths: BayPathSet): string {
    const log = join(paths.dataDir, "bay.log");
    return [
      '<?xml version="1.0" encoding="UTF-8"?>',
      `<!-- ${SERVICE_MARKER}. -->`,
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0">',
      "<dict>",
      `  <key>Label</key><string>${ServiceManager.LAUNCHD_LABEL}</string>`,
      "  <key>ProgramArguments</key>",
      "  <array>",
      `    <string>${install.shim}</string>`,
      "    <string>start</string>",
      "    <string>--foreground</string>",
      "    <string>--user</string>",
      "  </array>",
      "  <key>RunAtLoad</key><true/>",
      "  <key>KeepAlive</key><true/>",
      `  <key>StandardOutPath</key><string>${log}</string>`,
      `  <key>StandardErrorPath</key><string>${log}</string>`,
      "</dict>",
      "</plist>",
      "",
    ].join("\n");
  }

  /**
   * Why this host has a Go Bay, or undefined when it has none: its unit or
   * LaunchAgent (which `bay install` would replace, under the same name), or
   * its binary under the prefix.
   */
  public goBay(mode: BayMode, install: InstallPaths): string | undefined {
    const unit = this.services.unitPath(mode);
    if (existsSync(unit)) {
      const text = readFileSync(unit, "utf8");
      if (!text.includes(SERVICE_MARKER)) {
        return `${unit} is not one bay install wrote (a Go Bay's)`;
      }
    }
    const binary = join(install.root, "bin", "bay");
    if (existsSync(binary)) {
      return `${binary} is a Go Bay binary`;
    }
    return undefined;
  }

  /** How to remove a Go Bay by hand, printed with the refusal. */
  public goBayRemoval(mode: BayMode, install: InstallPaths): string {
    const unit = this.services.unitPath(mode);
    if (this.services.supervisor() === "launchd") {
      return [
        `launchctl bootout gui/$(id -u)/${ServiceManager.LAUNCHD_LABEL}`,
        `rm ${unit} ${join(install.root, "bin", "bay")}`,
      ].join("\n");
    }
    const scope = mode === "user" ? "--user " : "";
    return [
      `systemctl ${scope}disable --now bay bay-agent 2>/dev/null`,
      ...(mode === "system"
        ? ["nft delete table inet bay_frontdoor 2>/dev/null"]
        : []),
      `rm -f ${unit} ${join(install.root, "bin", "bay")}`,
      `rm -rf ${unit}.d`,
      `systemctl ${scope}daemon-reload`,
      "Keep the Go Bay's data folder until its apps are redeployed from Lore.",
    ].join("\n");
  }
}
