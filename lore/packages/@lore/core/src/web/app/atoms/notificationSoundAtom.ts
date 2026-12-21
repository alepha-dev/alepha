import { $atom, z } from "alepha";

/**
 * Whether this browser plays the notification chime (#Q5651), on by
 * default. Per device, not per account: kept in `localStorage` by
 * `NotificationSoundPreference`, which also follows a change made in
 * another tab.
 */
export const notificationSoundAtom = $atom({
  name: "lore.notification.sound",
  schema: z.object({ enabled: z.boolean() }),
  default: { enabled: true },
});
