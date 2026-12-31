import { $hook, $inject } from "alepha";

import { ConfigStore } from "../config/ConfigStore.ts";
import { BayDoctor } from "../core/BayDoctor.ts";
import type { DoctorResult } from "../core/BayDoctor.ts";
import { BayPaths } from "../core/BayPaths.ts";
import {
  ACCOUNT_FED_TOOLS,
  noHostSignIn,
  signInCommand,
} from "../helpers/hostChecks.ts";
import { ProcessRunner } from "./ProcessRunner.ts";
import { ToolProbes } from "./ToolProbes.ts";

export interface Tool {
  name: string;
  kind: string;
  found: boolean;
  error?: string;
  signedIn?: boolean;
}

/**
 * `bay doctor`'s runners checks: who jobs run as, an agent CLI to run, and
 * the tools a job needs signed in (and `lore`, which must not be).
 */
export class RunnersDoctorChecks {
  protected readonly doctor = $inject(BayDoctor);
  protected readonly config = $inject(ConfigStore);
  protected readonly paths = $inject(BayPaths);
  protected readonly runner = $inject(ProcessRunner);
  protected readonly probes = $inject(ToolProbes);

  /**
   * `runners.tools`' verdict on what the jobs user has (#Q5267): no agent CLI
   * fails; a signed-in `lore` warns; a signed-out tool a job signs in on the
   * host (Antigravity, Codex, `cf`) warns with its sign-in command; a signed-out
   * Claude, Copilot or `gh` is the default, since Lore hands each job its
   * credentials, and only noted.
   */
  public static toolsVerdict(
    tools: Tool[],
    jobs: { name: string; asSelf: boolean },
  ): DoctorResult {
    const agents = tools.filter(
      (t) => t.kind === "agent" && t.found && !t.error,
    );
    if (agents.length === 0) {
      return {
        status: "fail",
        detail: `no agent CLI is installed for ${jobs.name}`,
      };
    }
    if (tools.some((t) => t.name === "lore" && t.signedIn)) {
      return {
        status: "warn",
        detail: `the jobs user's lore CLI is signed in: a job would reach past its key's pins (lore logout as ${jobs.name})`,
      };
    }
    const out = tools.filter((t) => t.signedIn === false && t.name !== "lore");
    const host = out.filter((t) => !ACCOUNT_FED_TOOLS.has(t.name));
    const fed = out.filter((t) => ACCOUNT_FED_TOOLS.has(t.name));
    const notes = fed.map((t) => noHostSignIn(t.name));
    if (host.length > 0) {
      return {
        status: "warn",
        detail: [
          ...host.map(
            (t) =>
              `${t.name} signed out (${signInCommand(t.name, jobs.name, !jobs.asSelf)})`,
          ),
          ...notes,
        ].join("; "),
      };
    }
    return {
      status: "ok",
      detail: [agents.map((t) => t.name).join(", "), ...notes].join("; "),
    };
  }

  /**
   * `runners.docker`'s verdict (#Q6702): whether what a job reaches is what
   * `runners:docker` says. `reaches` is undefined on a host with no Docker.
   */
  public static dockerVerdict(
    on: boolean,
    jobs: { name: string; asSelf: boolean },
    reaches: boolean | undefined,
  ): DoctorResult {
    if (!on) {
      if (!reaches) return { status: "ok", detail: "jobs cannot use Docker" };
      return {
        status: "warn",
        detail: jobs.asSelf
          ? `runners:docker is off, but jobs run as ${jobs.name}, Bay's own user, which can use Docker: Bay cannot take that away. Turn the setting on to accept it, or take ${jobs.name} out of the group that opens Docker`
          : `runners:docker is off, but ${jobs.name} can still use Docker: its primary group or the socket's own mode lets it in`,
      };
    }
    if (reaches === undefined) {
      return {
        status: "warn",
        detail: "runners:docker is on, but this machine has no Docker socket",
      };
    }
    if (reaches) {
      return {
        status: "ok",
        detail:
          "every job can use Docker, and through it become root on this machine",
      };
    }
    return {
      status: "warn",
      detail: jobs.asSelf
        ? `runners:docker is on, but jobs run as ${jobs.name}, Bay's own user, which cannot use Docker: add it to the docker group, then restart Bay`
        : "runners:docker is on, but the Docker socket belongs to no group Bay can give a job",
    };
  }

  protected readonly onConfigure = $hook({
    on: "configure",
    handler: () => {
      this.doctor.register({
        name: "runners.user",
        docs: "lore-connector#who-a-job-runs-as",
        run: async (context) => {
          const config = await this.config.ensure(
            this.paths.forDoctor(context).config,
          );
          if (!config.runners.enabled)
            return { status: "skip", detail: "runners is off" };
          try {
            const jobs = await this.runner.jobsUser();
            return {
              status: "ok",
              detail: jobs.asSelf
                ? `jobs run as ${jobs.name}, Bay's own user`
                : `jobs run as ${jobs.name}`,
            };
          } catch (error) {
            return { status: "fail", detail: (error as Error).message };
          }
        },
      });

      this.doctor.register({
        name: "runners.docker",
        docs: "lore-connector#docker-in-jobs",
        run: async (context) => {
          const config = await this.config.ensure(
            this.paths.forDoctor(context).config,
          );
          if (!config.runners.enabled)
            return { status: "skip", detail: "runners is off" };
          let jobs: Awaited<ReturnType<ProcessRunner["jobsUser"]>>;
          try {
            jobs = await this.runner.jobsUser();
          } catch {
            return { status: "skip", detail: "no jobs user" };
          }
          return RunnersDoctorChecks.dockerVerdict(
            config.runners.docker,
            jobs,
            await this.runner.reachesDocker(jobs),
          );
        },
      });

      this.doctor.register({
        name: "runners.tools",
        docs: "lore-connector#agents",
        run: async (context) => {
          const config = await this.config.ensure(
            this.paths.forDoctor(context).config,
          );
          if (!config.runners.enabled)
            return { status: "skip", detail: "runners is off" };
          let jobs: Awaited<ReturnType<ProcessRunner["jobsUser"]>>;
          try {
            jobs = await this.runner.jobsUser();
          } catch {
            return { status: "skip", detail: "no jobs user" };
          }
          const tools = (await this.probes.readTools(jobs)) as Tool[];
          return RunnersDoctorChecks.toolsVerdict(tools, jobs);
        },
      });
    },
  });
}
