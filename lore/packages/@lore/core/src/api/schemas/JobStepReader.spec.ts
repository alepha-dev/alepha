import { describe, expect, it } from "vitest";

import { JobStepReader } from "./JobStepReader.ts";
import { TraceStepCards } from "./TraceStepCards.ts";

const line = (event: unknown) => JSON.stringify(event);
const use = (id: string, name: string, input: Record<string, unknown>) =>
  line({
    type: "assistant",
    message: { content: [{ type: "tool_use", id, name, input }] },
  });
const result = (id: string, content: string, isError = false) =>
  line({
    type: "user",
    message: {
      content: [
        {
          type: "tool_result",
          tool_use_id: id,
          content,
          ...(isError ? { is_error: true } : {}),
        },
      ],
    },
  });

describe("JobStepReader (#Q5878)", () => {
  const big = Array.from({ length: 2000 }, (_, i) => `line ${i}`).join("\n");
  const log = [
    line({ type: "system", subtype: "init", cwd: "/work/repo" }),
    use("toolu_edit", "Edit", {
      file_path: "/work/repo/src/big.ts",
      old_string: "a\n",
      new_string: big,
    }),
    result("toolu_edit", "The file was updated."),
    use("toolu_bash", "Bash", { command: "yarn vitest run" }),
    result("toolu_bash", `Exit code 1\n${big}`, true),
    use("toolu_other", "Bash", { command: "ls" }),
    result("toolu_other", "a\nb"),
  ].join("\n");

  it("reads an edit's hunks past the card's cut, its path relative to the checkout", () => {
    const card = TraceStepCards.editCard(
      "Edit",
      {
        file_path: "/work/repo/src/big.ts",
        old_string: "a\n",
        new_string: big,
      },
      undefined,
    );
    expect(card?.truncated).toBe(true);
    const [step] = JobStepReader.read(log, ["toolu_edit"]);
    expect(step).toMatchObject({
      id: "toolu_edit",
      name: "Edit",
      path: "src/big.ts",
      edits: 1,
    });
    expect(step!.truncated).toBeUndefined();
    expect(step!.hunks?.[0]?.new).toBe(big);
  });

  it("reads a command's whole output, failed, and only the steps asked, in their order", () => {
    const steps = JobStepReader.read(log, ["toolu_bash", "toolu_missing"]);
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ id: "toolu_bash", failed: true });
    expect(steps[0]!.output).toContain("line 1999");
  });

  it("keeps the head of an output past its budget, and says so", () => {
    const huge = "x".repeat(JobStepReader.TEXT_MAX + 10);
    const [step] = JobStepReader.read(
      [
        use("toolu_huge", "Bash", { command: "cat" }),
        result("toolu_huge", huge),
      ].join("\n"),
      ["toolu_huge"],
    );
    expect(step!.truncated).toBe(true);
    expect(step!.output!.length).toBeLessThanOrEqual(JobStepReader.TEXT_MAX);
  });

  it("reads only well-formed tool ids, and keeps every read under its total budget", () => {
    // A bare word would match every line of the log.
    expect(JobStepReader.read(log, ["type", "e", "toolu_bash"])).toHaveLength(
      1,
    );
    const chunk = "y".repeat(JobStepReader.TEXT_MAX);
    const ids = Array.from({ length: 6 }, (_, i) => `toolu_big_${i}`);
    const steps = JobStepReader.read(
      ids
        .flatMap((id) => [
          use(id, "Bash", { command: "cat" }),
          result(id, chunk),
        ])
        .join("\n"),
      ids,
    );
    const total = steps.reduce((sum, step) => sum + step.output!.length, 0);
    expect(total).toBeLessThanOrEqual(JobStepReader.TOTAL_MAX);
    expect(steps.at(-1)!.truncated).toBe(true);
  });
});
