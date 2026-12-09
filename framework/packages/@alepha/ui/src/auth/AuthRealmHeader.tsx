import * as React from "react";

void React;

import type { RealmConfig } from "alepha/api/users";

export interface AuthRealmHeaderProps {
  settings?: RealmConfig["settings"];
  realmName: string;
}

/**
 * The realm's name and description, above an auth page's card and outside
 * it: the card holds only the step (its title, its fields), so the page
 * never stacks two headings in one box. Every auth screen that knows its
 * realm shows it in the same place (sign in, register, reset password).
 */
export const AuthRealmHeader = (props: AuthRealmHeaderProps) => {
  const s = props.settings;
  if (!s?.displayName && !s?.description) return null;
  return (
    <div className="flex flex-col items-center gap-1">
      {s.displayName && (
        <h1 className="text-center text-xl font-semibold">{s.displayName}</h1>
      )}
      {s.description && (
        <p className="text-muted-foreground text-center text-sm text-balance">
          {s.description}
        </p>
      )}
    </div>
  );
};
