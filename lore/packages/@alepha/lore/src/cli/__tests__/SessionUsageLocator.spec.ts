import { Alepha } from "alepha";
import { FileSystemProvider, MemoryFileSystemProvider } from "alepha/system";
import { describe, it } from "vitest";

import { SessionUsageHighWater } from "../services/SessionUsageHighWater.ts";
import { SessionUsageLocator } from "../services/SessionUsageLocator.ts";

const boot = async (env: Record<string, string> = {}) => {
  const alepha = Alepha.create({
    env: { LOG_LEVEL: "error", HOME: "/home/me", ...env },
  }).with({ provide: FileSystemProvider, use: MemoryFileSystemProvider });
  const fs = alepha.inject(MemoryFileSystemProvider);
  const locator = alepha.inject(SessionUsageLocator);
  const marks = alepha.inject(SessionUsageHighWater);
  await alepha.start();
  return { fs, locator, marks };
};

/**
 * `lore quest usage add` finds the log of the session it runs in (#Q5137),
 * and remembers the last call it counted in each.
 */
describe("SessionUsageLocator", () => {
  it("names Claude Code's transcript by its session id", async ({ expect }) => {
    const { fs, locator } = await boot({ CLAUDE_CODE_SESSION_ID: "s2" });
    const dir = "/home/me/.claude/projects/-work-acme";
    await fs.writeFile(`${dir}/s1.jsonl`, "{}");
    await fs.writeFile(`${dir}/s2.jsonl`, "{}");
    expect(await locator.find("/work/acme")).toEqual({
      agent: "claude",
      path: `${dir}/s2.jsonl`,
    });
  });

  it("finds Claude Code's transcript after a cd, and lists its subagents' logs", async ({
    expect,
  }) => {
    const { fs, locator } = await boot({ CLAUDE_CODE_SESSION_ID: "s3" });
    const root = "/home/me/.claude/projects/-work";
    await fs.writeFile(`${root}/s3.jsonl`, "{}");
    await fs.writeFile(`${root}/s3/subagents/agent-a.jsonl`, "{}");
    const found = await locator.find("/work/acme");
    expect(found).toEqual({ agent: "claude", path: `${root}/s3.jsonl` });
    expect(await locator.logsOf("claude", found!.path)).toEqual([
      `${root}/s3.jsonl`,
      `${root}/s3/subagents/agent-a.jsonl`,
    ]);
  });

  it("finds the Copilot session that started in the directory", async ({
    expect,
  }) => {
    const { fs, locator } = await boot();
    const start = (cwd: string) =>
      JSON.stringify({ type: "session.start", data: { context: { cwd } } });
    const root = "/home/me/.copilot/session-state";
    await fs.writeFile(`${root}/a/events.jsonl`, `${start("/elsewhere")}\n`);
    await fs.writeFile(`${root}/b/events.jsonl`, `${start("/work/acme")}\n`);
    expect(await locator.find("/work/acme", "copilot")).toEqual({
      agent: "copilot",
      path: `${root}/b/events.jsonl`,
    });
    expect(await locator.find("/nowhere")).toBeUndefined();
  });

  it("tells an agent from a log's path", async ({ expect }) => {
    const { locator } = await boot();
    expect(locator.agentOf("/h/.copilot/session-state/x/events.jsonl")).toBe(
      "copilot",
    );
    expect(
      locator.agentOf(
        "/h/.gemini/antigravity-cli/brain/x/.system_generated/logs/transcript_full.jsonl",
      ),
    ).toBe("antigravity");
    expect(locator.agentOf("/h/.gemini/tmp/abc/chats/session-1.json")).toBe(
      "gemini-cli",
    );
    expect(locator.agentOf("/h/.claude/projects/-w/s.jsonl")).toBe("claude");
  });

  it("keeps the last call counted per log", async ({ expect }) => {
    const { marks } = await boot();
    expect(await marks.get("/log")).toBeUndefined();
    await marks.set("/log", { id: "msg_9", at: "2026-12-15T10:00:00.000Z" });
    expect(await marks.get("/log")).toEqual({
      id: "msg_9",
      at: "2026-12-15T10:00:00.000Z",
    });
  });
});
