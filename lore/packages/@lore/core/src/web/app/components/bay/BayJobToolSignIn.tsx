import { useI18n } from "alepha/react/i18n";

import { agentSpecOf } from "../../../../api/schemas/agentRegistry.ts";
import type { HostJobTool } from "../../../../api/schemas/hostInventoryJobsSchema.ts";
import type { I18n } from "../../services/I18n.ts";
import AgentQuotaBar from "../shared/AgentQuotaBar.tsx";

export interface BayJobToolSignInProps {
  tool: HostJobTool;
  /** The jobs user, for the command that signs a tool in or out. */
  user: string;
  /**
   * True when Bay runs as a normal user (`bay agent` / `jobsAsSelf`, #Q4640):
   * omit `sudo -iu <user>` from agent sign-in hints.
   */
  asSelf?: boolean;
  /**
   * The host's Bay runs jobs with their own GitHub token (#Q4365): gh's
   * sign-in is only for projects not connected to GitHub.
   */
  githubTokens?: boolean;
}

/**
 * One tool's sign-in on the Tools section (#Q4256, #Q4878): signed in (with
 * account and optional compact quota bar), signed out (with the command that
 * signs it in), or unknown. `lore` reads the other way round: signed in is a
 * warning, since a CLI signed in on the jobs user reaches past a job key's
 * pins. Host-only agent CLIs (`antigravity`) report their host login directly;
 * dual agents (`claude`, `copilot`) show their host login when signed in and
 * keep "Signs in with each job's agent account" otherwise.
 */
const BayJobToolSignIn = (props: BayJobToolSignInProps) => {
  const { tr } = useI18n<I18n, "en">();
  const { tool, user } = props;
  if (tool.kind === "agent") {
    const spec = agentSpecOf(tool.name);
    if (spec?.hostOnly) {
      if (tool.signedIn === true) {
        return (
          <span
            className="text-muted-foreground inline-flex flex-wrap items-center gap-2"
            data-testid="bay-job-tool-host-signed-in"
          >
            <span>
              {tool.account
                ? tr("hosts.tools.signedInAs", { args: [tool.account] })
                : tr("hosts.tools.signedIn")}
            </span>
            <AgentQuotaBar quota={tool.quota} />
          </span>
        );
      }
      if (tool.signedIn === false) {
        const baseCmd = spec.signInCommand ?? tool.name;
        const cmd = props.asSelf ? baseCmd : `sudo -iu ${user} ${baseCmd}`;
        return (
          <span
            className="text-danger"
            data-testid="bay-job-tool-host-signed-out"
          >
            {tr("hosts.tools.signedOut", { args: [cmd] })}
          </span>
        );
      }
      return (
        <span className="text-muted-foreground">
          {tr("hosts.tools.signInUnknown")}
        </span>
      );
    }
    if (tool.signedIn === true) {
      return (
        <span
          className="text-muted-foreground inline-flex flex-wrap items-center gap-2"
          data-testid="bay-job-tool-host-signed-in"
        >
          <span>
            {tool.account
              ? tr("hosts.tools.signedInAs", { args: [tool.account] })
              : tr("hosts.tools.signedIn")}{" "}
            {tr("hosts.tools.agentAccountOverride")}
          </span>
          <AgentQuotaBar quota={tool.quota} />
        </span>
      );
    }
    return (
      <span
        className="text-muted-foreground"
        data-testid="bay-job-tool-agent-account"
      >
        {tr("hosts.tools.agentAccount")}
      </span>
    );
  }
  if (["git", "docker", "node", "bun", "playwright-cli"].includes(tool.name))
    return null;
  if (tool.name === "lore") {
    return tool.signedIn ? (
      <span className="text-danger" data-testid="bay-job-tool-lore-warning">
        {tr("hosts.tools.loreSignedIn", {
          args: [`sudo -iu ${user} lore logout`],
        })}
      </span>
    ) : null;
  }
  if (tool.signedIn === true) {
    return (
      <span className="text-muted-foreground">
        {tool.account
          ? tr("hosts.tools.signedInAs", { args: [tool.account] })
          : tr("hosts.tools.signedIn")}
      </span>
    );
  }
  if (tool.signedIn === false && tool.name === "gh" && props.githubTokens) {
    return (
      <span
        className="text-muted-foreground"
        data-testid="bay-job-tool-gh-optional"
      >
        {tr("hosts.tools.ghOptional")}
      </span>
    );
  }
  if (tool.signedIn === false) {
    return (
      <span className="text-danger">
        {tr("hosts.tools.signedOut", {
          args: [`sudo -iu ${user} ${tool.name} auth login`],
        })}
      </span>
    );
  }
  return (
    <span className="text-muted-foreground">
      {tr("hosts.tools.signInUnknown")}
    </span>
  );
};

export default BayJobToolSignIn;
