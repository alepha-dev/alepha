import { describe, it } from "vitest";

import type { CiJobForm } from "../ciPipelineFormSchema.ts";
import {
  ciEditorNodeOf,
  freeJobKey,
  inserted,
  moved,
  needableJobs,
  removedJob,
  renamedNeeds,
} from "./ciEditorNodes.ts";

const job = (key: string, needs?: string[]): CiJobForm => ({
  key,
  needs,
  steps: [{ name: "Run", run: "true" }],
});

const needsOf = (jobs: CiJobForm[]) => jobs.map((it) => it.needs ?? []);

describe("ciEditorNodes (#Q6208)", () => {
  it("finds the item that shows a field", ({ expect }) => {
    expect(ciEditorNodeOf("/jobs/1/steps/2/env")).toEqual({
      kind: "step",
      job: 1,
      step: 2,
    });
    expect(ciEditorNodeOf("/jobs/1/services/0/image")).toEqual({
      kind: "job",
      job: 1,
    });
    expect(ciEditorNodeOf("/dispatchInputs/0/name")).toEqual({
      kind: "triggers",
    });
    expect(ciEditorNodeOf("/slug")).toBeUndefined();
  });

  it("moves and inserts without touching the list given", ({ expect }) => {
    const list = ["a", "b", "c"];
    expect(moved(list, 0, 2)).toEqual(["b", "c", "a"]);
    expect(inserted(list, 1, "x")).toEqual(["a", "x", "b", "c"]);
    expect(list).toEqual(["a", "b", "c"]);
  });

  it("offers a job every other one that does not wait for it", ({ expect }) => {
    const jobs = [job("a"), job("b", ["a"]), job("c", ["b"]), job("d")];
    expect(needableJobs(jobs, 0)).toEqual(["d"]);
    expect(needableJobs(jobs, 2)).toEqual(["a", "b", "d"]);
  });

  it("follows a renamed job, unless two hold the name", ({ expect }) => {
    const renamed = [job("x"), job("b", ["a", "z"])];
    expect(needsOf(renamedNeeds(renamed, "a", "x"))).toEqual([[], ["x", "z"]]);
    const twice = [job("x"), job("x"), job("b", ["a"])];
    expect(renamedNeeds(twice, "a", "x")).toBe(twice);
  });

  it("leaves no need of a removed job", ({ expect }) => {
    const jobs = [job("a"), job("b", ["a"])];
    expect(needsOf(removedJob(jobs, 0))).toEqual([[]]);
  });

  it("names a copy after the job it copies", ({ expect }) => {
    expect(freeJobKey([job("build")], "build")).toBe("build-2");
    expect(freeJobKey([job("build"), job("build-2")], "build-2")).toBe(
      "build-3",
    );
  });
});
