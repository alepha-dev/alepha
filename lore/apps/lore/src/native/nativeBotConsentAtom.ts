import { $atom, z } from "alepha";

/**
 * Whether the question of `NativeBotConsent` is on screen.
 */
export const nativeBotConsentAtom = $atom({
  name: "lore.native.botConsent",
  description: "Whether the app asks to send messages to an AI service",
  schema: z.boolean(),
  default: false,
});
