import * as React from "react";

void React;

import type { UserEntity } from "alepha/api/users";
import { useState } from "react";

import { Checkbox } from "../core/Checkbox.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "../core/Popover.tsx";
import { textLinkUnderlineClassName } from "../core/TextLink.tsx";
import { cn } from "../core/utils.ts";

export interface RoleMeta {
  name: string;
  default?: boolean;
  description?: string;
}

/**
 * The realm's roles, each description read through the app's dictionary
 * first (`admin.role.<name>.description`), so an app can translate the
 * descriptions it declares; the realm's own text is the default.
 */
export const localizeRoles = <T extends RoleMeta>(
  roles: ReadonlyArray<T>,
  tr: (key: string, options?: { default?: string }) => string,
): T[] =>
  roles.map((role) =>
    role.description
      ? {
          ...role,
          description: tr(`admin.role.${role.name}.description`, {
            default: role.description,
          }),
        }
      : role,
  );

export interface AdminUsersRolesPickerProps {
  user: UserEntity;
  /**
   * Role metadata from the realm. Empty while the fetch is in flight, or
   * permanently if it failed: the picker degrades rather than blocking.
   */
  availableRoles: ReadonlyArray<RoleMeta>;
  /**
   * Persist the row's full role list. The picker computes it: it is the only
   * place that knows the roles already toggled on this row, since the table
   * does not reload the row after a toggle.
   *
   * Resolves whether the change was saved: the picker shows it only then, so
   * a failed save, or a toggle dropped while another was in flight, leaves
   * the row as it was.
   */
  onToggle: (roles: string[]) => Promise<boolean>;
  rolesLabel: string;
  noRolesLabel: string;
  /**
   * When a change reaches the account: a role is read from the session's
   * token, so it applies at the next refresh rather than at once. Shown under
   * the roles when set.
   */
  appliesLabel?: string;
}

/**
 * Inline roles editor for a row of the users table.
 */
export const AdminUsersRolesPicker = (props: AdminUsersRolesPickerProps) => {
  const [open, setOpen] = useState(false);
  // The role being saved. While one is, every checkbox is disabled: a second
  // toggle would be dropped by the action anyway.
  const [pending, setPending] = useState<string | null>(null);
  // The users table no longer hard-reloads after a role toggle, so the row's
  // `user.roles` would stay stale. Track an optimistic override locally so the
  // label and checkboxes reflect the change immediately; re-sync whenever the
  // row's roles change (e.g. a table refresh from another action).
  const [optimisticRoles, setOptimisticRoles] = useState<string[] | null>(null);
  const [syncedRoles, setSyncedRoles] = useState(props.user.roles);
  if (props.user.roles !== syncedRoles) {
    setSyncedRoles(props.user.roles);
    setOptimisticRoles(null);
  }

  const userRoles = optimisticRoles ?? props.user.roles ?? [];
  const label =
    userRoles.length > 0 ? (
      userRoles.join(", ")
    ) : (
      <span className="text-muted-foreground">{props.noRolesLabel}</span>
    );

  // If the metadata fetch hasn't landed yet, union the user's roles
  // with a sane fallback so the popover still renders rows for everything
  // the user currently has. Default state isn't known until metadata
  // arrives: only the disable rule degrades.
  const rows: ReadonlyArray<RoleMeta> =
    props.availableRoles.length > 0
      ? props.availableRoles
      : userRoles.map((name) => ({ name }));

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            className={cn(
              textLinkUnderlineClassName,
              "hover:text-foreground text-start text-sm focus:outline-none focus-visible:decoration-current focus-visible:decoration-1",
            )}
          />
        }
      >
        {label}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-1">
        <div className="text-muted-foreground px-2 py-1.5 text-xs">
          {props.rolesLabel}
        </div>
        <div className="flex flex-col">
          {rows.map((role) => {
            const checked = userRoles.includes(role.name);
            const disabled = role.default === true || pending !== null;
            return (
              // `cursor-pointer` stays: the global rule in
              // `@alepha/ui/src/styles.css` covers controls and menu items,
              // and a `<label>` is neither. The whole row is the click target
              // here, not just the Checkbox inside it.
              <label
                key={role.name}
                className={
                  disabled
                    ? "flex cursor-not-allowed items-center gap-2 rounded-sm px-2 py-1.5 text-sm opacity-60"
                    : "hover:bg-hover hover:text-accent-foreground flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm"
                }
              >
                <Checkbox
                  checked={checked}
                  disabled={disabled}
                  onCheckedChange={async (next) => {
                    if (disabled) return;
                    setPending(role.name);
                    // Derived from the optimistic list, not from the stale
                    // row: the second toggle used to send a list missing the
                    // first one while the picker showed both.
                    const roles = next
                      ? Array.from(new Set([...userRoles, role.name]))
                      : userRoles.filter((r) => r !== role.name);
                    try {
                      if (await props.onToggle(roles)) {
                        setOptimisticRoles(roles);
                      }
                    } finally {
                      setPending(null);
                    }
                  }}
                />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span>{role.name}</span>
                  {role.description && (
                    <span className="text-muted-foreground text-xs">
                      {role.description}
                    </span>
                  )}
                </span>
                {role.default && (
                  <span className="text-muted-foreground text-[10px] uppercase">
                    default
                  </span>
                )}
              </label>
            );
          })}
        </div>
        {props.appliesLabel && (
          <div className="text-muted-foreground border-t px-2 py-1.5 text-xs">
            {props.appliesLabel}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
};
