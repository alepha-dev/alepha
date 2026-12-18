import { AlephaError } from "alepha";
import type { ComponentType } from "react";

import type { ProjectUser } from "../components/shared/useProjectUsers.ts";

/**
 * Props passed to each footer action rendered inside {@link ProjectUserCard}.
 */
export interface UserCardActionProps {
  /**
   * The project member shown in the card.
   */
  user: ProjectUser;
  /**
   * The signed-in viewer's user id, if any.
   */
  me?: string;
  /**
   * Closes the user card popover once the action completes or navigates.
   */
  close: () => void;
}

/**
 * One footer action registered on {@link UserCardActionRegistry}.
 */
export interface UserCardActionEntry {
  key: string;
  component: ComponentType<UserCardActionProps>;
  /**
   * Position among registered actions, lowest first. Defaults to 0.
   */
  order?: number;
}

/**
 * Cross-package extension point for footer actions on {@link ProjectUserCard}
 * (#Q5616).
 *
 * `@lore/core` owns the standard user profile card without importing feature
 * packages such as `@lore/chat`; `@lore/chat` registers the Direct Message
 * action here at boot from `ChatShell`.
 */
export class UserCardActionRegistry {
  protected readonly entries: UserCardActionEntry[] = [];

  public register(entry: UserCardActionEntry): void {
    if (this.entries.some((it) => it.key === entry.key)) {
      throw new AlephaError(
        `User card action '${entry.key}' is registered twice`,
      );
    }
    this.entries.push(entry);
    this.entries.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  }

  public actions(): UserCardActionEntry[] {
    return this.entries;
  }
}
