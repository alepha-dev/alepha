import type { HostJobResource } from "@lore/core/schemas";
import { describe, it } from "vitest";

import { jobMachineOf, tiedToMachine } from "./jobLane.ts";

const job = (input: Record<string, unknown>): HostJobResource =>
  ({ kind: "agent", input }) as unknown as HostJobResource;

describe("jobLane (#Q6755)", () => {
  it("ties a chat, a resumed session and a kept worktree to their machine, and lets a landing run move", ({
    expect,
  }) => {
    expect(tiedToMachine(job({ lane: "chat" }))).toBe(true);
    expect(tiedToMachine(job({ session: { resume: "abc" } }))).toBe(true);
    expect(
      tiedToMachine(job({ source: { mode: "write", resume: true } })),
    ).toBe(true);
    expect(
      tiedToMachine(
        job({ source: { mode: "write", resume: true, disposable: true } }),
      ),
    ).toBe(false);
    expect(tiedToMachine(job({ source: { mode: "write" } }))).toBe(false);
  });

  it("names a job's machine, else Auto for one waiting in the shared queue, else nothing", ({
    expect,
  }) => {
    expect(jobMachineOf({ machineSlug: "vps-1", shared: true }, "Auto")).toBe(
      "vps-1",
    );
    expect(jobMachineOf({ shared: true }, "Auto")).toBe("Auto");
    expect(jobMachineOf({}, "Auto")).toBeUndefined();
  });
});
