import { spawnSync } from "node:child_process";

import { $inject, z } from "alepha";
import { $command, CommandError } from "alepha/command";

import { ConfigStore } from "../config/ConfigStore.ts";
import { ControlClient } from "../control/ControlClient.ts";
import { BayOutput } from "../core/BayOutput.ts";
import { BayPaths } from "../core/BayPaths.ts";
import { userFlag } from "../helpers/flags.ts";
import {
  ACCOUNT_FED_TOOLS,
  noHostSignInReason,
  signInCommand,
} from "../runners/hostChecks.ts";
import { checkJobsUser, ProcessRunner } from "../runners/ProcessRunner.ts";
import { ToolProbes } from "../runners/ToolProbes.ts";
import type { JobWorkspace } from "../runners/Workspaces.ts";

interface Tool {
  name: string;
  kind: string;
  found: boolean;
  version?: string;
  signedIn?: boolean;
  account?: string;
  error?: string;
}

/**
 * `bay runners`: the agent jobs this machine runs.
 *
 * ```bash
 * sudo bay runners setup --user bay-agent   # as root: the dedicated jobs user
 * bay runners setup                         # as a user: jobs run as you
 * bay runners workspaces
 * bay runners workspace rm acme/fix-login
 * bay runners workspace rm acme             # every workspace of acme
 * ```
 *
 * Setup records who jobs run as and the PATH of the shell it runs in
 * (`runners:user`, `runners:path`), which stay this machine's whatever
 * config Lore sends, then says what the jobs user lacks: an agent CLI not
 * installed, a tool signed out. It installs nothing. Turning jobs on is
 * `runners:enabled`.
 */
export class RunnersCommand {
  protected readonly store = $inject(ConfigStore);
  protected readonly paths = $inject(BayPaths);
  protected readonly control = $inject(ControlClient);
  protected readonly out = $inject(BayOutput);
  protected readonly runner = $inject(ProcessRunner);
  protected readonly probes = $inject(ToolProbes);

  public readonly setup = $command({
    name: "setup",
    description: "Record the jobs user and its PATH, and check its tools",
    flags: z.object({
      user: z
        .text({
          description: "The dedicated Unix user jobs run as (Bay as root)",
        })
        .optional(),
      json: z.boolean().optional(),
    }),
    handler: async ({ flags }) => {
      const paths = this.paths.resolve();
      if (!this.runner.switchUser && flags.user) {
        throw new CommandError(
          "--user is for a Bay running as root: a Bay running as you runs its jobs as you",
        );
      }
      if (this.runner.switchUser) {
        const name =
          flags.user ?? (await this.store.load(paths.config)).runners.user;
        if (!name) {
          throw new CommandError(
            "name the jobs user: sudo bay runners setup --user bay-agent",
          );
        }
        let user = await this.runner.lookupUser(name).catch(() => undefined);
        if (!user) {
          this.out.line(`creating the jobs user ${name}`);
          const made = spawnSync("useradd", ["--create-home", "--", name], {
            stdio: "inherit",
          });
          if (made.status !== 0)
            throw new CommandError(`useradd ${name} failed`);
          user = await this.runner.lookupUser(name);
        }
        checkJobsUser(user, this.runner.selfUid);
        await this.store.set(paths.config, "runners:user", name);
      }
      if (process.env.PATH) {
        await this.store.set(paths.config, "runners:path", process.env.PATH);
      }
      await this.store.load(paths.config);
      const user = await this.runner.jobsUser();
      const tools = (await this.probes.readTools(user)) as Tool[];
      if (flags.json) {
        this.out.json({ user: user.name, asSelf: user.asSelf, tools });
        return;
      }
      for (const tool of tools) {
        const state = !tool.found
          ? "missing"
          : tool.error
            ? `error: ${tool.error}`
            : `${tool.version}${tool.signedIn === true ? `, signed in${tool.account ? ` as ${tool.account}` : ""}` : tool.signedIn === false ? (ACCOUNT_FED_TOOLS.has(tool.name) ? `, ${noHostSignInReason(tool.name)}` : ", signed out") : ""}`;
        this.out.line(`${tool.name.padEnd(16)} ${state}`);
      }
      const agents = tools.filter(
        (t) => t.kind === "agent" && t.found && !t.error,
      );
      const lore = tools.find((t) => t.name === "lore" && t.signedIn);
      if (lore) {
        this.out.line(
          `\nwarning: the jobs user's lore CLI is signed in: a job would reach past its key's pins (${user.asSelf ? "" : `sudo -iu ${user.name} `}lore logout)`,
        );
      }
      // Claude, Copilot and gh sign in per job with Lore's credentials
      // (#Q5267): only a tool the host itself signs in is asked for.
      for (const tool of tools.filter(
        (t) =>
          t.signedIn === false &&
          t.name !== "lore" &&
          !ACCOUNT_FED_TOOLS.has(t.name),
      )) {
        this.out.line(
          `sign ${tool.name} in: ${signInCommand(tool.name, user.name, !user.asSelf)}`,
        );
      }
      if (agents.length === 0) {
        throw new CommandError(
          `no agent CLI is installed for ${user.name}: install claude, copilot or agy as that user, then run setup again`,
        );
      }
      this.out.line(
        `\nready: agent jobs run as ${user.name}${await this.reload(paths.socket)}; bay set runners true turns them on`,
      );
    },
  });

  public readonly workspaces = $command({
    name: "workspaces",
    description: "List the jobs' workspaces, mirrors and read trees",
    flags: z.object({
      user: userFlag("The user-mode Bay's config, even as root"),
      json: z.boolean().optional(),
    }),
    handler: async ({ flags }) => {
      const paths = this.paths.resolve(flags.user);
      const { workspaces } = await this.control.request<{
        workspaces: JobWorkspace[];
      }>(paths.socket, "GET", "/v1/runners/workspaces");
      if (flags.json) {
        this.out.json(workspaces);
        return;
      }
      if (workspaces.length === 0) {
        this.out.line("no workspaces");
        return;
      }
      for (const w of workspaces) {
        this.out.line(
          `${`${w.project}/${w.name}`.padEnd(48)} ${w.kind.padEnd(10)} ${w.modified}`,
        );
      }
    },
  });

  public readonly rm = $command({
    name: "rm",
    description: "Remove a workspace, or every workspace of a project",
    args: z.text({ title: "workspace", description: "<project>[/<name>]" }),
    flags: z.object({
      user: userFlag("The user-mode Bay's config, even as root"),
    }),
    handler: async ({ args, flags }) => {
      const paths = this.paths.resolve(flags.user);
      const [project, workspace] = args.split("/", 2);
      const { removed } = await this.control.request<{ removed: number }>(
        paths.socket,
        "POST",
        "/v1/runners/workspaces/remove",
        { project, workspace },
      );
      this.out.line(`removed ${removed} workspace(s)`);
    },
  });

  public readonly workspace = $command({
    name: "workspace",
    description: "Manage one workspace",
    children: [this.rm],
    handler: () => {},
  });

  public readonly runners = $command({
    name: "runners",
    description: "The agent jobs this machine runs",
    children: [this.setup, this.workspaces, this.workspace],
    handler: () => {},
  });

  protected async reload(socket: string): Promise<string> {
    if (!(await this.control.alive(socket))) return "";
    await this.control.request(socket, "POST", "/v1/reload");
    return ", Bay reloaded";
  }
}
