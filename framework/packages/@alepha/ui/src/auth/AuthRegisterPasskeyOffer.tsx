import * as React from "react";

void React;

import type {
  MyPasskeyController,
  MyPasskeyList,
  RealmConfig,
} from "alepha/api/users";
import { useAction, useClient, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Fingerprint } from "lucide-react";
import { useEffect } from "react";

import { Button } from "../core/Button.tsx";
import { deviceLabel } from "./deviceLabel.ts";
import { usePasskey } from "./usePasskey.ts";

export interface AuthRegisterPasskeyOfferProps {
  realmConfig: RealmConfig;
  /**
   * The password the account was just created with, when it has one: the
   * proof the server asks for before adding a passkey to it.
   */
  password?: string;
  /**
   * Leave the screen: a passkey added, "Not now", or nothing to offer.
   */
  onDone: () => Promise<void> | void;
}

/**
 * The screen after an account is created, when the realm offers passkeys
 * and the browser can make one: "Add a passkey" or "Not now". Passes
 * straight through when there is nothing to offer, the account already
 * holding a passkey included.
 */
export const AuthRegisterPasskeyOffer = (
  props: AuthRegisterPasskeyOfferProps,
) => {
  const api = useClient<MyPasskeyController>();
  const passkey = usePasskey();
  const { tr } = useI18n();

  const offered = (props.realmConfig.settings.signIn ?? ["password"]).includes(
    "passkey",
  );
  const canOffer = offered && passkey.supported;

  const leave = useAction<[]>(
    {
      handler: async () => {
        await props.onDone();
      },
    },
    [props.onDone],
  );

  // Nothing to offer: on to the page, with no screen of its own.
  useEffect(() => {
    if (!canOffer) {
      void leave.run();
    }
    // Once, on the account just created.
  }, []);

  const passkeysQuery = useQuery<MyPasskeyList>(
    {
      enabled: canOffer,
      handler: ({ signal }) =>
        api.getMyPasskeys(
          {},
          { request: { signal } },
        ) as Promise<MyPasskeyList>,
      onSuccess: async (loaded) => {
        if (loaded.items.length > 0) {
          await leave.run();
        }
      },
      onError: async () => {
        await leave.run();
      },
    },
    [],
  );

  const list =
    passkeysQuery.data && passkeysQuery.data.items.length === 0
      ? passkeysQuery.data
      : undefined;

  const add = useAction<[]>(
    {
      handler: async () => {
        if (!list) return;
        const proof =
          list.proof === "password" && props.password
            ? { currentPassword: props.password }
            : undefined;
        if ((await passkey.register(proof, deviceLabel())).ok) {
          await props.onDone();
        }
      },
    },
    [list, props.password, passkey, props.onDone],
  );

  if (!list) {
    return null;
  }

  return (
    <div className="flex flex-col items-center gap-4 text-center">
      <Fingerprint className="text-primary size-10" />
      <h2 className="text-lg font-semibold">
        {tr("auth.register.passkeyTitle", { default: "Add a passkey" })}
      </h2>
      <p className="text-muted-foreground text-sm">
        {tr("auth.register.passkeyHint", {
          default:
            "Sign in next time with your fingerprint, face or device PIN.",
        })}
      </p>
      <Button
        type="button"
        className="w-full"
        loading={add.loading || passkey.loading}
        disabled={leave.loading}
        onClick={() => void add.run()}
      >
        {tr("auth.register.passkeyAdd", { default: "Add a passkey" })}
      </Button>
      <Button
        type="button"
        variant="minimal"
        className="w-full"
        loading={leave.loading}
        disabled={add.loading || passkey.loading}
        onClick={() => void leave.run()}
      >
        {tr("auth.register.passkeyLater", { default: "Not now" })}
      </Button>
    </div>
  );
};
