import { useAlepha } from "alepha/react";
import { useMemo } from "react";

import {
  NotificationChime,
  type NotificationChimePlayOptions,
} from "./NotificationChime.ts";

/**
 * What a component may do with the chime.
 */
export interface NotificationChimeHandle {
  play: (options?: NotificationChimePlayOptions) => Promise<boolean>;
  unlock: () => void;
  dismiss: (dedupeKey: string) => void;
}

/**
 * The container's {@link NotificationChime}.
 *
 * A started container that did not register it (`alepha.with(NotificationChime)`
 * before start) is locked, and injecting would throw: the handle then does
 * nothing, so a component playing a chime never breaks an app without one.
 */
export const useNotificationChime = (): NotificationChimeHandle => {
  const alepha = useAlepha();
  return useMemo<NotificationChimeHandle>(() => {
    if (alepha.has(NotificationChime) || !alepha.isStarted()) {
      const chime = alepha.inject(NotificationChime);
      return {
        play: (options) => chime.play(options),
        unlock: () => chime.unlock(),
        dismiss: (dedupeKey) => chime.dismiss(dedupeKey),
      };
    }
    return {
      play: async () => false,
      unlock: () => undefined,
      dismiss: () => undefined,
    };
  }, [alepha]);
};
