import { $inject } from "alepha";

import {
  AGENT_ADAPTERS,
  adapterFor,
  adapterNames,
  cfIsCloudflares,
  JOB_TOOLS,
} from "./adapters.ts";
import {
  parseAgyModels,
  parseAgyUsage,
  signInCommand,
  type ToolProbe,
} from "./hostChecks.ts";
import { type JobSpec, PULL_REF } from "./jobSpec.ts";
import { cut, type JobsUser, ProcessRunner } from "./ProcessRunner.ts";

/**
 * What the jobs user has: each tool found or not on its PATH, its version,
 * and whether it is signed in, read with the tool's own status command, as
 * the jobs user, with no model call.
 */
export class ToolProbes {
  protected readonly runner = $inject(ProcessRunner);

  /**
   * Each agent CLI, then the other tools, found or not on the jobs user's
   * PATH, with its version and whether it is signed in.
   */
  public async readTools(user: JobsUser): Promise<unknown[]> {
    const out: unknown[] = [];
    const read = async (
      name: string,
      kind: string,
      binary: string,
      args: string[],
      messages = false,
    ) => {
      const tool: Record<string, unknown> = {
        name,
        kind,
        messages,
        found: false,
      };
      try {
        this.runner.lookPath(user.home, binary);
      } catch {
        tool.error = `${binary} is not on the jobs user's PATH`;
        out.push(tool);
        return;
      }
      tool.found = true;
      try {
        const version = await this.runner.tool(user, binary, args);
        const text = (version.stdout || version.stderr).trim();
        if (version.code !== 0)
          throw new Error(
            cut(text || `exited with status ${version.code}`, 500),
          );
        if (name === "cf" && !cfIsCloudflares(text))
          throw new Error("this cf is not Cloudflare's");
        tool.version = cut(text.split("\n")[0] ?? "", 200);
        Object.assign(tool, await this.probe(user, name));
      } catch (error) {
        tool.error = cut((error as Error).message, 500);
      }
      out.push(tool);
    };
    for (const name of adapterNames()) {
      const adapter = AGENT_ADAPTERS[name]!;
      await read(
        adapter.name,
        "agent",
        adapter.binary,
        adapter.versionArgs,
        adapter.messages,
      );
    }
    for (const name of JOB_TOOLS) await read(name, "tool", name, ["--version"]);
    return out;
  }

  /**
   * Whether a tool is signed in, read with its own status command and no
   * model call. Unreadable is unknown, never signed out. `lore` must NOT be
   * signed in: a job's key is pinned to its project and quest, and a CLI
   * signed in on the jobs user would give every job that account's rights.
   */
  public async probe(user: JobsUser, name: string): Promise<ToolProbe> {
    const run = (binary: string, args: string[]) =>
      this.runner.tool(user, binary, args).catch(() => undefined);
    const json = (text: string) => {
      try {
        return JSON.parse(text.trim());
      } catch {
        return undefined;
      }
    };
    switch (name) {
      case "antigravity": {
        const usage = await run("agy", ["usage", "--json"]);
        if (!usage) return {};
        const probe = parseAgyUsage(usage.stdout, usage.stderr, usage.code);
        if (probe.signedIn) {
          const models = await run("agy", ["models"]);
          if (models?.code === 0) probe.models = parseAgyModels(models.stdout);
        }
        return probe;
      }
      case "claude": {
        const status = json(
          (await run("claude", ["auth", "status"]))?.stdout ?? "",
        );
        if (typeof status?.loggedIn !== "boolean") return {};
        return status.loggedIn
          ? { signedIn: true, account: String(status.email ?? "").trim() }
          : { signedIn: false };
      }
      case "gh": {
        const status = await run("gh", [
          "auth",
          "status",
          "--hostname",
          "github.com",
        ]);
        if (!status) return {};
        if (status.code !== 0) return { signedIn: false };
        const account = /account (\S+)/.exec(
          `${status.stdout}\n${status.stderr}`,
        )?.[1];
        return { signedIn: true, ...(account ? { account } : {}) };
      }
      case "cf": {
        const whoami = json(
          (await run("cf", ["auth", "whoami"]))?.stdout ?? "",
        );
        if (typeof whoami?.authenticated !== "boolean") return {};
        return whoami.authenticated
          ? { signedIn: true, account: String(whoami.email ?? "") }
          : { signedIn: false };
      }
      case "lore": {
        const list = await run("lore", ["project", "list", "--output", "json"]);
        if (list?.code === 0) return { signedIn: true };
        if (list?.code === 3) return { signedIn: false };
        return {};
      }
    }
    return {};
  }

  /**
   * Fail a job at once, before any git and before its agent starts, when a
   * tool it needs says it is signed out: the agent CLI on the host's own
   * login (no agent account), and `gh` for a job asking GitHub about a pull
   * request with no token of its own. An unknown sign-in lets it run.
   */
  public async requireSignedIn(user: JobsUser, spec: JobSpec): Promise<void> {
    if (spec.kind !== "agent") return;
    const needs: string[] = [];
    if (!spec.agentAccount) needs.push(adapterFor(spec.agent).name);
    const source = spec.source;
    if (
      source &&
      !spec.github &&
      PULL_REF.test(source.ref ?? "") &&
      (source.trust || (source.mode === "write" && !source.branch))
    ) {
      needs.push("gh");
    }
    for (const name of needs) {
      const binary = name === "gh" ? "gh" : adapterFor(name).binary;
      try {
        this.runner.lookPath(user.home, binary);
      } catch {
        continue;
      }
      if ((await this.probe(user, name)).signedIn === false) {
        throw new Error(
          `the jobs user's ${name} CLI is signed out: ${signInCommand(name, user.name, !user.asSelf)}`,
        );
      }
    }
  }
}
