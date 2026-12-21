import { type Infer, z } from "alepha";

import { CAPABILITY_KEYS } from "./capabilityKeySchema.ts";

/**
 * How a built-in bot works: `interactive` answers in a conversation (`@lore`,
 * a member's personal room, a Chat `@mention`); `job` runs as an agent job
 * behind a project-shared session in Agents mode (`@runner`), started from the
 * prompt launcher and never mentioned in a room.
 */
export const BUILTIN_BOT_MODES = ["interactive", "job"] as const;

export type BuiltinBotMode = (typeof BUILTIN_BOT_MODES)[number];

/**
 * A built-in bot as a module declares it on `BuiltinBotRegistry`, and as
 * the bot list answers it to the web: browser-safe, no function.
 *
 * - `handle` is what a message or a prompt names, reserved in every project.
 * - `sprite` names the pixel sprite it is drawn with (#Q5811), one of
 *   `BotSprites.BUILTIN` in `@lore/chat` (`lore`, `runner`, `reviewer`, ...).
 * - `needs` gates it like a built-in prompt's: a project without the
 *   capability (and option) neither lists nor runs it. A `job`-mode bot
 *   needs `prompts` too, which it need not name. `repository` also asks
 *   for a connected repository (`@lander`, which lands pull requests).
 * - `defaultPlaybook` and `defaultTools` are what a run uses until the
 *   project overrides them in Settings > Bots.
 */
export const builtinBotSchema = z.object({
  handle: z.text({ maxLength: 32 }),
  name: z.text({ maxLength: 60 }),
  sprite: z.text({ maxLength: 32 }),
  mode: z.enum(BUILTIN_BOT_MODES),
  needs: z
    .object({
      capability: z.enum(CAPABILITY_KEYS),
      option: z.text({ maxLength: 40 }).optional(),
      repository: z.boolean().optional(),
    })
    .optional(),
  defaultPlaybook: z.text({ size: "rich" }).optional(),
  defaultTools: z.array(z.text({ maxLength: 100 })).optional(),
});

export type BuiltinBot = Infer<typeof builtinBotSchema>;
