import { type Infer, z } from "alepha";

import { agentSpecOf } from "./agentRegistry.ts";
import type { HostJobTool } from "./hostInventoryJobsSchema.ts";

/**
 * Where a job of an Agent host gets a tool's sign-in (#Q5267), so a tool
 * signed out on the host reads as what it is rather than as a host to fix:
 *
 * - `host`: signed in on the host itself;
 * - `account`: an agent a project account signs in per job (Claude,
 *   Copilot), and the project holds one: {@link projectAccount} names it;
 * - `token`: `gh`, which each job gets its own `GH_TOKEN` for;
 * - `needed`: signed out on the host, and nothing else signs it in: a
 *   host-only agent (Antigravity, Codex), an agent the project holds no account
 *   for, or a host tool (`cf`). Only this one asks for a sign-in there.
 *
 * The agent the project defaults to on the host's own sign-in
 * (`hostDefault`, `<Agent> (host)`) is read as the host's, whatever
 * accounts the project holds: a run naming nothing takes that sign-in.
 *
 * Absent when the host says nothing of the tool's sign-in.
 */
export const agentHostToolSignInSchema = z.enum([
  "host",
  "account",
  "token",
  "needed",
]);

export type AgentHostToolSignIn = Infer<typeof agentHostToolSignInSchema>;

export const agentHostToolSignIn = (
  tool: Pick<HostJobTool, "name" | "signedIn">,
  accounts: ReadonlyArray<{
    name: string;
    agent: string;
    isDefault?: boolean;
    revokedAt?: string;
  }>,
  hostDefault?: string,
): { signIn?: AgentHostToolSignIn; projectAccount?: string } => {
  if (tool.name === "lore") return {};
  if (tool.name === "gh") return { signIn: "token" };
  const spec = agentSpecOf(tool.name);
  if (spec && !spec.hostOnly && tool.name !== hostDefault) {
    const usable = accounts.filter(
      (it) => it.agent === tool.name && !it.revokedAt,
    );
    const account = usable.find((it) => it.isDefault) ?? usable[0];
    if (account) return { signIn: "account", projectAccount: account.name };
  }
  if (tool.signedIn === true) return { signIn: "host" };
  if (tool.signedIn === false) return { signIn: "needed" };
  return {};
};
