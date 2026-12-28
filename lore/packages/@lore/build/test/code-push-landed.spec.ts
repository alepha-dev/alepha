import { CommitReferenceRegistry } from "@lore/core/api";
import { afterEach, describe, it } from "vitest";

import { CodePushRecorder } from "../src/api/index.ts";
import { bootCodeRepo, type CodeRepoContext } from "./fixtures/codeRepo.ts";

describe("CodePushRecorder: Quest Flow default-branch landing hook (#Q5761)", () => {
  let ctx: CodeRepoContext;

  afterEach(async () => {
    await ctx?.stop();
  });

  it("emits CommitReferenceRegistry.landed when commits naming #Q<n> reach the default branch", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo();
    const h = ctx.history;
    const baseSha = h.commit("base", { "a.txt": "1\n" });
    const nextSha = h.commit("feat(api): add /api/ping (#Q6)", {
      "ping.ts": "export const ping = true;\n",
    });
    h.push();

    const landed: Array<{
      projectId: number;
      commitSha: string;
      branch: string;
      numbers: number[];
      commits?: Array<{ sha: string; message: string }>;
      jobId?: string;
    }> = [];
    ctx.alepha
      .inject(CommitReferenceRegistry)
      .registerLanding(async (event) => {
        landed.push(event);
      });

    // Simulate a receive-pack response accepting refs/heads/main
    const pktLine = (text: string) =>
      `${(text.length + 4).toString(16).padStart(4, "0")}${text}`;
    const pkt = `${pktLine("unpack ok\n")}${pktLine("ok refs/heads/main\n")}0000`;
    const recorder = ctx.alepha.inject(CodePushRecorder);
    const push = {
      repository: ctx.repository,
      repoPath: ctx.repository.slug,
      user: ctx.owner as never,
      commands: [
        {
          ref: "refs/heads/main",
          oldId: baseSha,
          newId: nextSha,
        },
      ],
      capabilities: ["report-status"],
      pushOptions: [],
    };
    const response = new TextEncoder().encode(pkt);
    await recorder.record(push, response);

    expect(landed).toEqual([
      {
        projectId: ctx.projectId,
        commitSha: nextSha,
        branch: "main",
        numbers: [6],
        // For Plan to tell a quest carried from one mentioned (#Q6468).
        commits: [{ sha: nextSha, message: "feat(api): add /api/ping (#Q6)" }],
      },
    ]);

    // A job's push says which job, for the landing to be signed (#Q5921).
    const jobId = crypto.randomUUID();
    await recorder.record({ ...push, jobId }, response);
    expect(landed.at(-1)).toMatchObject({ numbers: [6], jobId });
  });
});
