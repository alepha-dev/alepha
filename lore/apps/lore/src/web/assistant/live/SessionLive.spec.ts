import type { ChatMessageResource } from "@lore/chat/schemas";
import type { JobCiRun } from "@lore/core/schemas";
import { describe, it } from "vitest";

import { SessionLive } from "./SessionLive.ts";

type Run = NonNullable<ChatMessageResource["agentRun"]>;
type Tool = NonNullable<Run["tools"]>[number];

const T0 = "2026-12-29T22:48:00.000Z";
const at = (seconds: number) =>
  new Date(Date.parse(T0) + seconds * 1000).toISOString();

const answer = (run: Partial<Run>): ChatMessageResource[] => [
  {
    id: "m1",
    roomId: "r1",
    createdAt: T0,
    agent: "runner",
    body: "",
    mentions: [],
    references: [],
    reactions: [],
    attachments: [],
    agentRun: { status: "running", startedAt: T0, ...run } as Run,
  } as unknown as ChatMessageResource,
];

const bash = (command: string, more: Partial<Tool> = {}): Tool =>
  ({
    id: "t1",
    name: "host_bash",
    state: "running",
    kind: "shell",
    target: command,
    startedAt: at(0),
    ...more,
  }) as Tool;

describe("SessionLive (#Q6540)", () => {
  it("says nothing of a job that does not run", ({ expect }) => {
    expect(SessionLive.read([])).toBeUndefined();
    expect(SessionLive.read(answer({ status: "done" }))).toBeUndefined();
  });

  it("thinks since the last call ended", ({ expect }) => {
    const live = SessionLive.read(
      answer({ tools: [bash("ls", { state: "done", durationMs: 4000 })] }),
    );
    expect(live).toEqual({ phase: "thinking", since: at(4), steps: [] });
  });

  it("names the call in flight, over one in the background", ({ expect }) => {
    const live = SessionLive.read(
      answer({
        tools: [
          bash("yarn build", { id: "bg", background: true }),
          bash("yarn vitest run", { id: "fg", startedAt: at(9) }),
        ],
      }),
    );
    expect(live?.phase).toBe("running");
    expect(live?.since).toBe(at(9));
    expect(live?.main).toMatchObject({ id: "fg", topic: "tests" });
    expect(live?.steps.map((step) => step.id)).toEqual(["bg", "fg"]);
  });

  it("knows the quest an update is about", ({ expect }) => {
    const call = (tool: string) =>
      SessionLive.read(
        answer({
          tools: [
            bash("", {
              name: `mcp__lore__${tool}`,
              kind: undefined,
              card: { type: "lore", tool, entity: "quest", number: 12 },
            } as Partial<Tool>),
          ],
        }),
      )?.main?.quest;
    expect(call("quest_update")).toBe(12);
    expect(call("quest_get")).toBeUndefined();
  });

  it("thinks while a command runs in the background", ({ expect }) => {
    const live = SessionLive.read(
      answer({ tools: [bash("yarn build", { background: true })] }),
    );
    expect(live?.phase).toBe("thinking");
    expect(live?.steps).toHaveLength(1);
  });

  it("carries how far its command says it is (#Q6543)", ({ expect }) => {
    const tests = { shards: [], failures: [] };
    const live = SessionLive.read(
      answer({
        tools: [
          bash("yarn v", {
            card: {
              type: "shell",
              command: "yarn v",
              outputTail: [],
              outputLines: 0,
              run: { tests },
            },
          }),
        ],
      }),
    );
    expect(live?.main?.run).toEqual({ tests });
  });

  it("waits once its turn ended on a background command", ({ expect }) => {
    const live = SessionLive.read(
      answer({
        tools: [bash("cd lore && yarn v > v.log 2>&1", { background: true })],
        waits: [{ from: at(30) }],
      }),
    );
    expect(live).toMatchObject({
      phase: "waiting",
      since: at(30),
      main: { topic: "verify", label: "yarn v > v.log 2>&1" },
    });
  });

  it("reads what a command runs past how it is started", ({ expect }) => {
    expect(
      SessionLive.commandLabel(
        "cd /work/lore\nenv -u LORE_URL -u LORE_API_KEY LOG=1 timeout 200 yarn vitest run chat",
      ),
    ).toBe("yarn vitest run chat");
    expect(SessionLive.topicOf("env -u A timeout 9 yarn vitest run")).toBe(
      "tests",
    );
    expect(SessionLive.topicOf("yarn alepha verify")).toBe("verify");
    expect(SessionLive.topicOf("cd framework && yarn v")).toBe("verify");
    expect(SessionLive.topicOf("git log --grep 'yarn v'")).toBe("command");
  });
});

/**
 * A job whose call started a CI run and answered (#Q6574): nothing of the
 * run is in its messages.
 */
describe("SessionLive.withCi (#Q6574)", () => {
  const ci = (over: Partial<JobCiRun> = {}): JobCiRun => ({
    ci: "github",
    id: "run",
    jobId: "job",
    name: "Release",
    ref: "main",
    status: "running",
    requestedAt: at(1),
    startedAt: at(5),
    jobs: [],
    ...over,
  });

  it("waits on the run once the agent has nothing else to do, or ended its turn", ({
    expect,
  }) => {
    const thinking = SessionLive.read(answer({}));
    const waiting = { phase: "waiting", since: at(5), ci: ci(), steps: [] };
    expect(SessionLive.withCi(thinking, [ci()])).toEqual(waiting);
    expect(SessionLive.withCi(undefined, [ci()])).toEqual(waiting);
    expect(
      SessionLive.withCi(undefined, [ci({ startedAt: undefined })])?.since,
    ).toBe(at(1));
  });

  it("keeps the call in flight, with the run beside it", ({ expect }) => {
    const live = SessionLive.read(answer({ tools: [bash("sleep 60")] }));
    const shown = SessionLive.withCi(live, [ci()]);
    expect(shown?.phase).toBe("running");
    expect(shown?.main?.label).toBe("sleep 60");
    expect(shown?.ci?.id).toBe("run");
  });

  it("changes nothing once the run ended", ({ expect }) => {
    const live = SessionLive.read(answer({}));
    expect(SessionLive.withCi(live, [ci({ status: "passed" })])).toBe(live);
    expect(SessionLive.withCi(undefined, [])).toBeUndefined();
  });

  it("knows an answer that starts one, and when that call moved on", ({
    expect,
  }) => {
    const starters = (...tools: Tool[]) =>
      SessionLive.ciStarters(answer({ tools })[0]!);
    const call = (state: Tool["state"]) =>
      bash("", { name: "mcp__lore__workflow_run", kind: undefined, state });
    expect(starters(bash("ls"))).toBeUndefined();
    expect(starters(call("running"))).toBe("0:running");
    expect(starters(bash("ls"), call("done"))).toBe("1:done");
    expect(starters(bash("lore ci dispatch release"))).toBe("0:running");
  });
});
