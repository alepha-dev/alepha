import {
  agentRunSchema,
  agentRunSourceSchema,
  projectParamsSchema,
} from "@lore/core/schemas";
import {
  agentHostToolSignInSchema,
  hostJobToolSchema,
} from "@lore/core/schemas";
import { z } from "alepha";

// -----------------------------------------------------------------------------
// agent_hosts (#Q4225)
// -----------------------------------------------------------------------------

export const agentHostsParamsSchema = projectParamsSchema;

export const agentHostsResultSchema = z.object({
  hosts: z.array(
    z.object({
      id: z.uuid(),
      slug: z.string(),
      status: z.string().optional(),
      error: z.string().optional(),
      default: z.boolean(),
      agents: z.array(z.string()),
      tools: z.array(
        hostJobToolSchema.extend({
          signIn: agentHostToolSignInSchema
            .optional()
            .describe(
              "Where a job gets this tool's sign-in: host (signed in on the host), account (a project agent account, named by projectAccount), token (gh: each job gets its own) or needed (signed out on the host and nothing else signs it in: the only one to sign in there).",
            ),
          projectAccount: z.string().optional(),
        }),
      ),
    }),
  ),
});

// -----------------------------------------------------------------------------
// agent_run (#Q4674)
// -----------------------------------------------------------------------------

export const agentRunParamsSchema = projectParamsSchema.extend({
  text: z
    .string()
    .trim()
    .min(1)
    .max(131_072)
    .describe("The words the agent runs, as they are: its whole brief."),
  host: agentRunSchema.shape.host.describe(
    "The Agent host, by slug; absent, the project's default (agent_hosts).",
  ),
  agentAccount: agentRunSchema.shape.agentAccount.describe(
    "The agent account, by name; absent, the project's default (account_list). The account decides the agent. Mutually exclusive with agent.",
  ),
  agent: agentRunSchema.shape.agent.describe(
    "Explicit host-login agent id (e.g. antigravity, codex, claude): runs on the host's own sign-in with no project agent account. Mutually exclusive with agentAccount.",
  ),
  model: agentRunSchema.shape.model.describe(
    "The model; absent, the agent CLI's default.",
  ),
  ref: agentRunSourceSchema.shape.ref.describe(
    "The ref of the project's repository the agent reads: a branch, a tag, a commit or pull/<n>/head; absent, the default branch.",
  ),
  timeout: z
    .integer()
    .min(60)
    .optional()
    .describe("The job's time in seconds; absent, the default (4 h)."),
  idle: z
    .integer()
    .min(60)
    .max(43_200)
    .optional()
    .describe(
      "The job's idle window in seconds: an agent silent that long is poked once, then stopped as timed out when as long again (10 min at most) brings still nothing. Absent, the run it continues', else 20 min.",
    ),
  continue: z
    .uuid()
    .optional()
    .describe(
      "A free-text run that failed, timed out or was cancelled: continue it on its host, in its workspace, resuming its agent session. text is what it is told next.",
    ),
});

export const agentRunResultSchema = z.object({
  jobId: z.uuid(),
  url: z.string(),
});
