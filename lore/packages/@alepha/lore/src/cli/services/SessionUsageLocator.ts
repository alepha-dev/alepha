import { createHash } from "node:crypto";

import { $env, $inject, z } from "alepha";
import { FileSystemProvider } from "alepha/system";

import type { SessionUsageAgent } from "../../usage/index.ts";

/**
 * Finds the local log of the agent session `lore quest usage add` runs in
 * (#E212, #Q5137), by agent:
 *
 * - **Claude Code**: `CLAUDE_CODE_SESSION_ID`, set in every command a
 *   Claude Code session runs, names its transcript exactly, in whichever
 *   project directory it was started from; else the most
 *   recently written transcript of the working directory, under
 *   `~/.claude/projects/<the directory, every other character a dash>/`
 *   (or `CLAUDE_CONFIG_DIR`).
 * - **Copilot CLI**: the most recently written
 *   `~/.copilot/session-state/<session>/events.jsonl` whose session started
 *   in the working directory.
 * - **Gemini CLI**: the most recently written
 *   `~/.gemini/tmp/<sha256 of the directory>/chats/session-*.json`.
 * - **Antigravity**: its logs do not say which directory a conversation
 *   worked in, so it is read only from `--session <path>`.
 *
 * With no agent named, the most recently written log among the agents
 * found wins. `--session` overrides it all.
 */
export class SessionUsageLocator {
  protected readonly fs = $inject(FileSystemProvider);

  protected readonly env = $env(
    z.object({
      HOME: z.text({ default: "", secret: false }).optional(),
      USERPROFILE: z.text({ default: "", secret: false }).optional(),
      CLAUDE_CONFIG_DIR: z.text({ default: "", secret: false }).optional(),
      CLAUDE_CODE_SESSION_ID: z.text({ default: "", secret: false }).optional(),
    }),
  );

  /**
   * The agents read from a log found on their own.
   */
  public static readonly FOUND: SessionUsageAgent[] = [
    "claude",
    "copilot",
    "gemini-cli",
  ];

  /**
   * The log of the session working in `cwd`, for one agent or the most
   * recent of all, or nothing.
   */
  public async find(
    cwd: string,
    agent?: SessionUsageAgent,
  ): Promise<{ agent: SessionUsageAgent; path: string } | undefined> {
    const agents = agent ? [agent] : SessionUsageLocator.FOUND;
    let best:
      | { agent: SessionUsageAgent; path: string; at: number }
      | undefined;
    for (const it of agents) {
      const found = await this.findFor(it, cwd).catch(() => undefined);
      if (found && (!best || found.at > best.at)) {
        best = { agent: it, ...found };
      }
    }
    return best ? { agent: best.agent, path: best.path } : undefined;
  }

  /**
   * The logs a session's calls are spread over: a Claude Code transcript's
   * subagents write their own, under `<session>/subagents/`, and their
   * calls are the session's too.
   */
  public async logsOf(
    agent: SessionUsageAgent,
    path: string,
  ): Promise<string[]> {
    if (agent !== "claude" || !path.endsWith(".jsonl")) return [path];
    const dir = this.fs.join(path.slice(0, -".jsonl".length), "subagents");
    if (!(await this.fs.exists(dir))) return [path];
    return [
      path,
      ...(await this.fs.ls(dir))
        .filter((name) => name.endsWith(".jsonl"))
        .map((name) => this.fs.join(dir, name)),
    ];
  }

  /**
   * The agent a log given by path belongs to, from where it lives.
   */
  public agentOf(path: string): SessionUsageAgent | undefined {
    const normal = path.replaceAll("\\", "/");
    if (normal.includes("/.copilot/")) return "copilot";
    if (normal.includes("/brain/") || normal.includes("antigravity")) {
      return "antigravity";
    }
    if (normal.includes("/.gemini/")) return "gemini-cli";
    if (normal.includes("/.claude") || normal.endsWith(".jsonl")) {
      return "claude";
    }
    return undefined;
  }

  protected async findFor(
    agent: SessionUsageAgent,
    cwd: string,
  ): Promise<{ path: string; at: number } | undefined> {
    switch (agent) {
      case "claude":
        return this.claude(cwd);
      case "copilot":
        return this.copilot(cwd);
      case "gemini-cli":
        return this.gemini(cwd);
      case "antigravity":
        return undefined;
    }
  }

  protected async claude(
    cwd: string,
  ): Promise<{ path: string; at: number } | undefined> {
    const root = this.env.CLAUDE_CONFIG_DIR
      ? this.fs.join(this.env.CLAUDE_CONFIG_DIR, "projects")
      : this.fs.join(this.home(), ".claude", "projects");
    const dir = this.fs.join(root, cwd.replace(/[^a-zA-Z0-9]/g, "-"));
    const session = this.env.CLAUDE_CODE_SESSION_ID;
    if (session && /^[\w-]+$/.test(session)) {
      const path = this.fs.join(dir, `${session}.jsonl`);
      if (await this.fs.exists(path)) return this.stamp(path);
      // The session started in another directory (a parent, before a
      // `cd`): its id still names its transcript, wherever it is.
      if (await this.fs.exists(root)) {
        for (const name of await this.fs.ls(root)) {
          const other = this.fs.join(root, name, `${session}.jsonl`);
          if (await this.fs.exists(other)) return this.stamp(other);
        }
      }
    }
    if (!(await this.fs.exists(dir))) return undefined;
    return this.newest(
      (await this.fs.ls(dir))
        .filter((name) => name.endsWith(".jsonl"))
        .map((name) => this.fs.join(dir, name)),
    );
  }

  protected async copilot(
    cwd: string,
  ): Promise<{ path: string; at: number } | undefined> {
    const root = this.fs.join(this.home(), ".copilot", "session-state");
    if (!(await this.fs.exists(root))) return undefined;
    const candidates: string[] = [];
    for (const name of await this.fs.ls(root)) {
      const path = this.fs.join(root, name, "events.jsonl");
      if (!(await this.fs.exists(path))) continue;
      if ((await this.copilotCwd(path)) === cwd) candidates.push(path);
    }
    return this.newest(candidates);
  }

  /**
   * The working directory a Copilot session started in: its first event,
   * `session.start`, says so.
   */
  protected async copilotCwd(path: string): Promise<string | undefined> {
    const text = await this.fs.readTextFile(path);
    const end = text.indexOf("\n");
    const first = end < 0 ? text : text.slice(0, end);
    try {
      const event = JSON.parse(first);
      return event?.type === "session.start"
        ? event.data?.context?.cwd
        : undefined;
    } catch {
      return undefined;
    }
  }

  protected async gemini(
    cwd: string,
  ): Promise<{ path: string; at: number } | undefined> {
    const hash = createHash("sha256").update(cwd).digest("hex");
    const dir = this.fs.join(this.home(), ".gemini", "tmp", hash, "chats");
    if (!(await this.fs.exists(dir))) return undefined;
    return this.newest(
      (await this.fs.ls(dir))
        .filter((name) => name.startsWith("session-") && name.endsWith(".json"))
        .map((name) => this.fs.join(dir, name)),
    );
  }

  protected async newest(
    paths: string[],
  ): Promise<{ path: string; at: number } | undefined> {
    let best: { path: string; at: number } | undefined;
    for (const path of paths) {
      const found = await this.stamp(path);
      if (!best || found.at > best.at) best = found;
    }
    return best;
  }

  protected async stamp(path: string): Promise<{ path: string; at: number }> {
    return { path, at: (await this.fs.stat(path)).mtimeMs };
  }

  protected home(): string {
    return this.env.HOME || this.env.USERPROFILE || "";
  }
}
