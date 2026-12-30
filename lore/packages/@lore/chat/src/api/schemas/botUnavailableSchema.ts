import { type Infer, z } from "alepha";

/**
 * Why a bot cannot answer now (#Q6607), as `BotEngine` refuses it: `reason`
 * is the sentence shown, `code` says which settings solve it.
 */
export const botUnavailableSchema = z.object({
  code: z.enum([
    "no_host",
    "host_not_found",
    "host_offline",
    "bay_needs_upgrade",
    "no_account",
    "account_not_found",
    "account_revoked",
    "unsupported_agent",
    "agent_missing_on_host",
    "agent_signed_out",
    "invalid_model",
    "source_needs_repository",
  ]),
  reason: z.string(),
});

export type BotUnavailable = Infer<typeof botUnavailableSchema>;
