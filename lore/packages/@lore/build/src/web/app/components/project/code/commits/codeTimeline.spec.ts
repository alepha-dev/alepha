import { describe, it } from "vitest";

import type { CodeLogEntry } from "../../../../../../api/schemas/codeLogEntrySchema.ts";
import { codeTimeline } from "./codeTimeline.ts";

/**
 * Which commits landed together (#E257): Verify runs on the last commit of a
 * push, and answers for the ones pushed with it.
 */
describe("codeTimeline", () => {
  const NOON = Date.UTC(2026, 11, 22, 12) / 1000;
  const commit = (
    sha: string,
    committedAt: number,
    state?: "passing" | "failing",
  ): CodeLogEntry => ({
    sha,
    subject: sha,
    authorName: "Ada",
    authorEmail: "ada@example.com",
    authoredAt: committedAt,
    committedAt,
    parents: [],
    quests: [],
    verify: state && { state },
  });
  const dayOf = (seconds: number) =>
    new Date(seconds * 1000).toISOString().slice(0, 10);
  const shapeOf = (commits: CodeLogEntry[], joined?: boolean) =>
    codeTimeline(commits, dayOf, joined).map(({ day, rows }) => [
      day,
      ...rows.map(
        (it) =>
          `${it.commit.sha}<${it.verified?.sha ?? "-"}${it.joinedUp ? "^" : ""}${it.joinedDown ? "v" : ""}`,
      ),
    ]);

  it("joins the commits under a verified one, up to the next landing", ({
    expect,
  }) => {
    expect(
      shapeOf([
        commit("a", NOON, "passing"),
        commit("b", NOON - 1),
        commit("c", NOON - 2),
        commit("d", NOON - 60, "failing"),
        commit("e", NOON - 61),
      ]),
    ).toEqual([["2026-12-22", "a<av", "b<a^v", "c<a^", "d<dv", "e<d^"]]);
  });

  it("joins nothing pushed long before, nor anything after a gap", ({
    expect,
  }) => {
    expect(
      shapeOf([
        commit("a", NOON, "passing"),
        commit("b", NOON - 3600),
        commit("c", NOON - 3601),
      ]),
    ).toEqual([["2026-12-22", "a<a", "b<-", "c<-"]]);
  });

  it("keeps a landing's result across midnight, drawn apart", ({ expect }) => {
    const midnight = Date.UTC(2026, 11, 22) / 1000;
    expect(
      shapeOf([
        commit("a", midnight + 1, "passing"),
        commit("b", midnight - 1),
        commit("c", midnight - 2),
      ]),
    ).toEqual([
      ["2026-12-22", "a<a"],
      ["2026-12-21", "b<av", "c<a^"],
    ]);
  });

  it("joins nothing in a narrowed history", ({ expect }) => {
    expect(
      shapeOf([commit("a", NOON, "passing"), commit("b", NOON - 1)], false),
    ).toEqual([["2026-12-22", "a<a", "b<-"]]);
  });
});
