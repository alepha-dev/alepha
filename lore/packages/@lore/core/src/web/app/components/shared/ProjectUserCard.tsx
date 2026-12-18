import {
  Badge,
  cn,
  Popover,
  PopoverContent,
  PopoverTrigger,
  UserAvatar,
} from "@alepha/ui";
import { useAlepha } from "alepha/react";
import { useAuth } from "alepha/react/auth";
import { useI18n } from "alepha/react/i18n";
import { type ReactNode, useState } from "react";

import { displayName } from "../../../../schemas/displayName.ts";
import { UserCardActionRegistry } from "../../registries/UserCardActionRegistry.ts";
import type { ProjectUser } from "./useProjectUsers.ts";

export interface ProjectUserCardProps {
  /**
   * The project member to display. When absent (deleted account, external
   * reporter, or system entry), renders `fallback ?? children` as plain
   * content with no interactive popover.
   */
  user?: ProjectUser;
  /**
   * Plain content rendered when `user` is absent. Defaults to `children`.
   */
  fallback?: ReactNode;
  /**
   * Optional contextual line shown beneath the identity details (e.g.
   * "Assigned 2 days ago").
   */
  detail?: ReactNode;
  /**
   * Trigger content (an avatar, a name, or both).
   */
  children: ReactNode;
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
  /**
   * Extra classes on the `<button>` trigger wrapping `children`.
   */
  triggerClassName?: string;
  /**
   * Accessible label used with `iconOnly` when the trigger contains only an
   * avatar with no visible name text; defaults to the card summary.
   */
  triggerAriaLabel?: string;
  /**
   * True when `children` has no visible text label (e.g. an avatar-only
   * trigger): adds a visually hidden label inside the button so assistive tech
   * reads the person's identity without conflicting with monogram initials.
   */
  iconOnly?: boolean;
  /**
   * Optional `data-testid` on the trigger button.
   */
  triggerTestId?: string;
  /**
   * Stop click event propagation on the trigger and open card content (e.g.
   * inside clickable table rows so clicking the avatar or actions inside the
   * card never navigates to the row).
   */
  stopPropagation?: boolean;
}

/**
 * Standard click-triggered user profile card popover reused across Lore
 * (#Q5616): wraps an avatar, a name, or both in an accessible button and opens
 * a card showing the member's larger avatar, display name, "You" badge for
 * self, rank, `@handle`, email (when returned by the server), join date,
 * optional contextual detail, and registered footer actions (such as Direct
 * Message from `@lore/chat`).
 */
export const ProjectUserCard = (props: ProjectUserCardProps) => {
  const { tr, l } = useI18n();
  const alepha = useAlepha();
  const auth = useAuth();
  const [open, setOpen] = useState(false);

  const user = props.user;
  if (!user) {
    return <>{props.fallback ?? props.children}</>;
  }

  const me = auth.user?.id;
  const isMe = !!me && user.id === me;
  const name = displayName(user, user.id);
  const handle = user.username ? `@${user.username}` : undefined;
  const showHandle = !!handle && handle !== `@${name}`;
  const showEmail = !!user.email && user.email !== name;
  const defaultLabel = [name, showHandle ? handle : undefined, user.rank]
    .filter(Boolean)
    .join(", ");
  const actions = alepha.has(UserCardActionRegistry)
    ? alepha.inject(UserCardActionRegistry).actions()
    : [];

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            data-testid={props.triggerTestId ?? "project-user-trigger"}
            onClick={(event) => {
              if (props.stopPropagation) event.stopPropagation();
            }}
            className={cn(
              "focus-visible:ring-ring/50 inline-flex cursor-pointer items-center rounded-sm text-left outline-none focus-visible:ring-[3px]",
              props.triggerClassName,
            )}
          />
        }
      >
        {props.children}
        {props.iconOnly && (
          <span className="sr-only">
            {props.triggerAriaLabel ?? defaultLabel}
          </span>
        )}
      </PopoverTrigger>
      <PopoverContent
        side={props.side ?? "bottom"}
        align={props.align ?? "start"}
        className="w-72 gap-0 p-0"
        data-testid="project-user-card"
        onClick={
          props.stopPropagation ? (event) => event.stopPropagation() : undefined
        }
      >
        <div className="flex items-start gap-3 p-3.5">
          <UserAvatar public user={user} alt="" className="size-11 shrink-0" />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex min-w-0 flex-wrap items-center gap-1.5">
              <span
                className="truncate text-sm font-semibold"
                data-testid="project-user-card-name"
              >
                {name}
              </span>
              {isMe && (
                <Badge
                  variant="tint"
                  tone="info"
                  className="shrink-0 px-1.5 py-0 text-[10px] leading-4 font-normal"
                  data-testid="project-user-card-you"
                >
                  {tr("user.card.you")}
                </Badge>
              )}
              {user.rank && (
                <Badge
                  variant="tint"
                  tone="neutral"
                  className="shrink-0 px-1.5 py-0 text-[10px] leading-4 font-normal"
                  data-testid="project-user-card-rank"
                >
                  {user.rank}
                </Badge>
              )}
            </span>
            {showHandle && (
              <span
                className="text-muted-foreground truncate text-xs"
                data-testid="project-user-card-handle"
              >
                {handle}
              </span>
            )}
            {showEmail && (
              <span
                className="text-muted-foreground truncate text-xs"
                data-testid="project-user-card-email"
              >
                {user.email}
              </span>
            )}
            {user.joinedAt && (
              <span
                className="text-muted-foreground/80 mt-0.5 truncate text-[11px]"
                data-testid="project-user-card-joined"
              >
                {tr("user.card.joined", {
                  args: [l(user.joinedAt, { date: "ll" })],
                })}
              </span>
            )}
            {props.detail && (
              <span
                className="text-muted-foreground/80 mt-0.5 truncate text-[11px]"
                data-testid="project-user-card-detail"
              >
                {props.detail}
              </span>
            )}
          </div>
        </div>
        {actions.length > 0 && (
          <div
            className="border-border flex flex-col gap-1.5 border-t px-3.5 py-2.5 empty:hidden"
            data-testid="project-user-card-actions"
          >
            {actions.map((entry) => {
              const Action = entry.component;
              return (
                <Action
                  key={entry.key}
                  user={user}
                  me={me}
                  close={() => setOpen(false)}
                />
              );
            })}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
};
