import * as React from "react";

void React;

import type { RealmConfig } from "alepha/api/users";
import { useI18n } from "alepha/react/i18n";
import { alephaServerAuthRoutes } from "alepha/server/auth";
import { ChevronDown, UserRoundCog } from "lucide-react";
import { useRef } from "react";

import { Button } from "../core/Button.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../core/DropdownMenu.tsx";

export interface AuthTestAccountsProps {
  /**
   * The accounts the realm config lists: `TEST_ACCOUNTS`, on a server bound to
   * a loopback address only.
   */
  accounts: NonNullable<RealmConfig["testAccounts"]>;
  /**
   * Where the page sends the visitor once signed in.
   */
  redirect: string;
}

/**
 * The sign-in page's test accounts, drawn like an external provider: one
 * button, opening the list. Picking one posts its id, a full page load rather
 * than a fetch: the server answers the session and where to land.
 */
export const AuthTestAccounts = (props: AuthTestAccountsProps) => {
  const { tr } = useI18n();
  const form = useRef<HTMLFormElement>(null);
  const picked = useRef<HTMLInputElement>(null);

  const pick = (id: string) => {
    picked.current!.value = id;
    form.current!.requestSubmit();
  };

  return (
    <form
      ref={form}
      method="post"
      action={alephaServerAuthRoutes.testAccount}
      className="flex flex-col"
    >
      <input ref={picked} type="hidden" name="account" />
      <input type="hidden" name="redirect" value={props.redirect} />
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button type="button" variant="outlined" />}
        >
          <UserRoundCog className="size-4" />
          {tr("auth.login.testAccount", { default: "Use a test account" })}
          <ChevronDown className="text-muted-foreground size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent className="w-(--anchor-width)">
          {props.accounts.map((account) => (
            <DropdownMenuItem
              key={account.id}
              className="flex-col items-start gap-0"
              onClick={() => pick(account.id)}
            >
              {account.name}
              {account.title && (
                <span className="text-muted-foreground text-xs">
                  {account.title}
                </span>
              )}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </form>
  );
};
