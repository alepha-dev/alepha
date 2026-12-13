import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { $inject } from "alepha";

import type { BayMode, BayPathSet } from "../core/BayPaths.ts";
import { ServiceManager } from "../core/ServiceManager.ts";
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
 */
export class ServiceFiles {
  protected readonly services = $inject(ServiceManager);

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
      "",
      "[Install]",
      `WantedBy=${user ? "default.target" : "multi-user.target"}`,
      "",
    ].join("\n");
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
