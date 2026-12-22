import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { AlephaError, $inject } from "alepha";

import { BayDocs } from "../core/BayDocs.ts";
import {
  AGENT_ADAPTERS,
  adapterFor,
  adapterNames,
  cfIsCloudflares,
  JOB_TOOLS,
} from "../helpers/adapters.ts";
import {
  CLAUDE_KEYCHAIN_SERVICE,
  claudeAccessToken,
  fetchClaudeUsage,
  parseRateLimitEvent,
} from "../helpers/claudeQuota.ts";
import {
  parseAgyModels,
  parseAgyUsage,
  parseCodexModels,
  parseCodexQuota,
  parseCodexStatus,
  signInCommand,
  type ToolProbe,
  type ToolQuota,
} from "../helpers/hostChecks.ts";
import { type JobSpec, PULL_REF } from "../helpers/jobSpec.ts";
import { type JobsUser, ProcessRunner } from "./ProcessRunner.ts";
import { LineSplitter } from "./results.ts";

/**
 * What the jobs user has: each tool found or not on its PATH, its version,
 * and whether it is signed in, read with the tool's own status command, as
 * the jobs user, with no model call.
 */
export class ToolProbes {
  protected readonly runner = $inject(ProcessRunner);
  /** How the usage endpoint is reached; a spec swaps it. */
  protected fetcher: typeof fetch = fetch;
  /** The last rate-limit windows a Claude job on the host login reported, by jobs user. */
  protected readonly rateLimits = new Map<string, ToolQuota[]>();

  /**
   * A line a Claude job on the jobs user's own login wrote: a
   * `rate_limit_event` there is that login's quota, kept as the fallback
   * when the usage endpoint gives nothing. A job on an agent account
   * reports that account's quota, never the host's: not passed here.
   */
  public noteClaudeLine(user: JobsUser, line: string): void {
    const quota = parseRateLimitEvent(line);
    if (quota) this.rateLimits.set(user.name, quota);
  }

  /**
   * The host Claude sign-in's quota: the usage endpoint with the jobs
   * user's own access token, held for this one request and never written
   * or refreshed, else the last rate-limit event, else unknown.
   */
  public async claudeQuota(user: JobsUser): Promise<ToolQuota[] | undefined> {
    const stored = await this.claudeCredentials(user);
    const token = stored ? claudeAccessToken(stored) : undefined;
    const quota = token
      ? await fetchClaudeUsage(token, this.fetcher)
      : undefined;
    return quota ?? this.rateLimits.get(user.name);
  }

  /**
   * Claude Code's stored credentials for the jobs user: the file it keeps
   * on Linux, or the login keychain on macOS. Undefined when unreadable.
   */
  protected async claudeCredentials(
    user: JobsUser,
  ): Promise<string | undefined> {
    const file = await readFile(
      join(user.home, ".claude", ".credentials.json"),
      "utf8",
    ).catch(() => undefined);
    if (file || process.platform !== "darwin") return file;
    const keychain = await this.runner
      .tool(
        user,
        "security",
        ["find-generic-password", "-s", CLAUDE_KEYCHAIN_SERVICE, "-w"],
        {},
        "/usr/bin/security",
      )
      .catch(() => undefined);
    return keychain?.code === 0 ? keychain.stdout : undefined;
  }

  /** How long Codex's app server has to answer a probe. */
  public codexReadMillis = 15_000;

  /**
   * Read from Codex's own app server, as the jobs user, with no model call:
   * JSON-RPC, one message per line. It leaves as soon as its stdin closes,
   * so that stays open until every answer is in. An answer that is an error
   * reads undefined.
   */
  protected codexRead(user: JobsUser, methods: string[]): Promise<unknown[]> {
    return new Promise((resolve, reject) => {
      const child = this.runner.spawn(
        user,
        this.runner.lookPath(user.home, "codex-acp"),
        ["cli", "app-server"],
        { cwd: user.home, env: this.runner.env(user) },
      );
      const answers = new Map<number, unknown>();
      const send = (message: unknown) =>
        child.stdin?.write(`${JSON.stringify(message)}\n`);
      const finish = () => {
        clearTimeout(timer);
        child.stdin?.end();
        this.runner.killGroup(child.pid);
        resolve(methods.map((_, index) => answers.get(index + 1)));
      };
      const timer = setTimeout(finish, this.codexReadMillis);
      const lines = new LineSplitter((line) => {
        let message: Record<string, any>;
        try {
          message = JSON.parse(line);
        } catch {
          return;
        }
        if (typeof message?.id !== "number" || message.method) return;
        if (message.id === 0) {
          send({ method: "initialized" });
          for (const [index, method] of methods.entries())
            send({ id: index + 1, method, params: {} });
          return;
        }
        answers.set(message.id, message.result);
        if (answers.size === methods.length) finish();
      });
      child.stdin?.on("error", () => {});
      child.stderr?.resume();
      child.stdout?.setEncoding("utf8").on("data", (d: string) => {
        lines.write(d);
      });
      child.on("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.on("exit", finish);
      send({
        id: 0,
        method: "initialize",
        params: { clientInfo: { name: "bay", title: "Bay", version: "0" } },
      });
    });
  }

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
          throw new AlephaError(
            ProcessRunner.cut(
              text || `exited with status ${version.code}`,
              500,
            ),
          );
        if (name === "cf" && !cfIsCloudflares(text))
          throw new AlephaError("this cf is not Cloudflare's");
        tool.version = ProcessRunner.cut(text.split("\n")[0] ?? "", 200);
        Object.assign(tool, await this.probe(user, name));
      } catch (error) {
        tool.error = ProcessRunner.cut((error as Error).message, 500);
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
        if (!status.loggedIn) return { signedIn: false };
        const quota = await this.claudeQuota(user).catch(() => undefined);
        return {
          signedIn: true,
          account: String(status.email ?? "").trim(),
          ...(quota ? { quota } : {}),
        };
      }
      case "codex": {
        const status = await run("codex-acp", ["cli", "login", "status"]);
        if (!status) return {};
        const probe = parseCodexStatus(
          `${status.stdout}\n${status.stderr}`,
          status.code,
        );
        if (!probe.signedIn) return probe;
        const [limits, models] = await this.codexRead(user, [
          "account/rateLimits/read",
          "model/list",
        ]).catch(() => []);
        const quota = parseCodexQuota(limits);
        const listed = parseCodexModels(models);
        return {
          ...probe,
          ...(quota ? { quota } : {}),
          ...(listed ? { models: listed } : {}),
        };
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
    if (spec.kind === "ci") return;
    if (spec.kind !== "agent") return;
    const needs: string[] = [];
    if (!spec.agentAccount) needs.push(adapterFor(spec.agent).name);
    const source = spec.source;
    if (
      source &&
      !spec.github &&
      PULL_REF.test(source.ref ?? "") &&
      source.mode === "write" &&
      !source.branch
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
        throw new AlephaError(
          `the jobs user's ${name} CLI is signed out: ${signInCommand(name, user.name, !user.asSelf)}; ${BayDocs.seeDocs(name === "gh" ? "lore-connector#repositories-and-git-credentials" : "lore-connector#agents")}`,
        );
      }
    }
  }
}
