import { BadgeProvider } from "@alepha/capacitor";
import { inboxUnreadAtom } from "@alepha/ui/shell";
import { $hook, $inject, Alepha } from "alepha";
import { $logger } from "alepha/logger";
import { currentUserAtom } from "alepha/security";

/**
 * The app's icon carries the bell's count (#Q6157).
 *
 * While the app is closed, each push brings the number. While it is open,
 * the count on screen (`inboxUnreadAtom`, kept live by the inbox feed) is the
 * one that holds: put again when the app comes back or a push arrives, since
 * the system may have changed the icon with the count standing still.
 *
 * A count nobody has read yet leaves the icon as the last push made it.
 */
export class NativeBadge {
  protected readonly alepha = $inject(Alepha);
  protected readonly log = $logger();
  protected readonly badge = $inject(BadgeProvider);

  protected readonly onCount = $hook({
    on: "state:mutated",
    handler: ({ key }) => {
      if (key === inboxUnreadAtom.key) {
        void this.sync();
      }
    },
  });

  protected readonly onReturn = $hook({
    on: "capacitor:app:stateChanged",
    handler: ({ active }) => (active ? this.sync() : undefined),
  });

  protected readonly onPush = $hook({
    on: "capacitor:push:received",
    handler: () => this.sync(),
  });

  /**
   * Somebody else's count must not stay on the icon of a phone they left.
   */
  protected readonly onSignOut = $hook({
    on: "react:auth:logout:before",
    handler: () => this.put(0),
  });

  protected async sync(): Promise<void> {
    const count = this.alepha.store.get(inboxUnreadAtom)?.count;
    if (count !== undefined && this.alepha.store.get(currentUserAtom)) {
      await this.put(count);
    }
  }

  protected async put(count: number): Promise<void> {
    if (!this.badge.isAvailable()) {
      return;
    }
    try {
      await this.badge.set(count);
    } catch (error) {
      this.log.warn("The unread count is not on the app's icon", error);
    }
  }
}
