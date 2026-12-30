import { describe, it } from "vitest";

import { JobSilence } from "../src/api/schemas/JobSilence.ts";

/**
 * The silence of a job as its machine counts it (#Q6544).
 */
describe("JobSilence (#Q6544)", () => {
  const start = Date.parse("2026-12-30T10:00:00.000Z");
  const minutes = (count: number) => start + count * 60_000;
  const at = (count: number) => new Date(minutes(count)).toISOString();
  const job = (pokedAt?: string) => ({
    status: "running",
    startedAt: at(-60),
    lastEventAt: at(0),
    idle: {
      seconds: 1200,
      windowSeconds: 600,
      ...(pokedAt ? { pokedAt } : {}),
    },
  });

  it("says nothing before half the window", ({ expect }) => {
    expect(JobSilence.read(job(), minutes(9))).toBeUndefined();
  });

  it("counts down to the poke, then to the stop", ({ expect }) => {
    expect(JobSilence.read(job(), minutes(14))).toEqual({
      silentMs: 14 * 60_000,
      poked: false,
      pokeInMs: 6 * 60_000,
    });
    expect(JobSilence.read(job(at(20)), minutes(23))).toEqual({
      silentMs: 23 * 60_000,
      poked: true,
      stopInMs: 7 * 60_000,
    });
  });

  it("counts a second silence to its stop: a job is poked once", ({
    expect,
  }) => {
    const again = { ...job(at(20)), lastEventAt: at(21) };
    expect(JobSilence.read(again, minutes(35))).toEqual({
      silentMs: 14 * 60_000,
      poked: false,
      stopInMs: 16 * 60_000,
    });
  });

  it("follows a short window, a job seen moving, and one that ended", ({
    expect,
  }) => {
    const short = {
      status: "running",
      lastEventAt: at(0),
      idleSeconds: 120,
    };
    expect(JobSilence.read(short, minutes(1))).toEqual({
      silentMs: 60_000,
      poked: false,
    });
    expect(JobSilence.read(job(), minutes(14), minutes(12))).toBeUndefined();
    expect(
      JobSilence.read({ ...job(), status: "succeeded" }, minutes(14)),
    ).toBeUndefined();
  });
});
