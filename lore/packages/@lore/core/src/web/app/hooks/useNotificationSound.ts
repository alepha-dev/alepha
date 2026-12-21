import { useInject, useStore } from "alepha/react";
import { useEffect } from "react";

import { notificationSoundAtom } from "../atoms/notificationSoundAtom.ts";
import { NotificationSoundPreference } from "../services/NotificationSoundPreference.ts";

/**
 * Whether this browser plays the notification chime, and the switch
 * (#Q5651). Reads the stored setting on mount and follows other tabs.
 */
export const useNotificationSound = (): [
  enabled: boolean,
  set: (enabled: boolean) => void,
] => {
  const preference = useInject(NotificationSoundPreference);
  const [state] = useStore(notificationSoundAtom);
  useEffect(() => {
    preference.load();
  }, [preference]);
  return [state.enabled !== false, (enabled) => preference.set(enabled)];
};
