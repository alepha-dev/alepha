import { describe, expect, it } from "vitest";

import { MachineSystem } from "./MachineSystem.ts";
import { machineSystemLogos } from "./machineSystemLogos.ts";

describe("MachineSystem (#Q6745)", () => {
  it.each([
    ["Ubuntu 24.04.1 LTS", "ubuntu"],
    ["Debian GNU/Linux 12 (bookworm)", "debian"],
    ["Fedora Linux 41 (Server Edition)", "fedora"],
    ["Alpine Linux v3.20", "alpine"],
    ["Arch Linux", "arch"],
    ["Red Hat Enterprise Linux 9.4 (Plow)", "redhat"],
    ["CentOS Stream 9", "centos"],
    ["Rocky Linux 9.4 (Blue Onyx)", "rocky"],
    ["AlmaLinux 9.4 (Seafoam Ocelot)", "alma"],
    // No logo of their own: Tux, whatever else their name holds.
    ["Linux Mint 22", "linux"],
    ["openSUSE Leap 15.6", "linux"],
  ])("draws %s as %s, under its full name", (os, id) => {
    expect(MachineSystem.of({ os, platform: "linux" })).toEqual({
      id,
      name: os,
    });
  });

  it("knows a Mac and Windows by their inventory or their platform", () => {
    expect(MachineSystem.of({ os: "macOS 15.1", platform: "darwin" })).toEqual({
      id: "macos",
      name: "macOS 15.1",
    });
    expect(MachineSystem.of({ platform: "darwin" })).toEqual({
      id: "macos",
      name: "macOS",
    });
    expect(MachineSystem.of({ platform: "win32" })?.id).toBe("windows");
  });

  it("falls back on the platform without an inventory, and on nothing without either", () => {
    expect(MachineSystem.of({ platform: "linux" })).toEqual({
      id: "linux",
      name: "Linux",
    });
    expect(MachineSystem.of({ os: "  ", platform: "linux" })?.name).toBe(
      "Linux",
    );
    expect(MachineSystem.of({})).toBeUndefined();
    expect(MachineSystem.of({ platform: "constructor" })).toBeUndefined();
    expect(MachineSystem.of({ os: "Haiku" })).toBeUndefined();
  });

  it("has one distinct path per system", () => {
    const paths = Object.values(machineSystemLogos);
    expect(new Set(paths).size).toBe(paths.length);
    for (const path of paths) expect(path).toMatch(/^[Mm][\d\s.,\-a-zA-Z]+$/);
  });
});
