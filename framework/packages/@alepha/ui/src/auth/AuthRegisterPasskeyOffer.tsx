import * as React from "react";

void React;

import type {
  MyPasskeyController,
  MyPasskeyList,
  RealmConfig,
} from "alepha/api/users";
import { useClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Fingerprint } from "lucide-react";
import { useEffect, useState } from "react";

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
  const [list, setList] = useState<MyPasskeyList>();
  const [leaving, setLeaving] = useState(false);

  const offered = (props.realmConfig.settings.signIn ?? ["password"]).includes(
    "passkey",
  );

  const leave = async () => {
    setLeaving(true);
    await props.onDone();
  };

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      // Nothing to offer: on to the page, with no screen of its own.
      if (!offered || !passkey.supported) {
        await props.onDone();
        return;
      }
      try {
        const loaded = (await api.getMyPasskeys()) as MyPasskeyList;
        if (cancelled) return;
        if (loaded.items.length > 0) {
          await props.onDone();
          return;
        }
        setList(loaded);
      } catch {
        if (!cancelled) await props.onDone();
      }
    })();
    return () => {
      cancelled = true;
    };
    // Once, on the account just created.
  }, []);

  if (!list) {
    return null;
  }

  const add = async () => {
    const proof =
      list.proof === "password" && props.password
        ? { currentPassword: props.password }
        : undefined;
    if (await passkey.register(proof, deviceLabel())) {
      await leave();
    }
  };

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
        loading={passkey.loading}
        disabled={leaving}
        onClick={() => void add()}
      >
        {tr("auth.register.passkeyAdd", { default: "Add a passkey" })}
      </Button>
      <Button
        type="button"
        variant="minimal"
        className="w-full"
        loading={leaving}
        disabled={passkey.loading}
        onClick={() => void leave()}
      >
        {tr("auth.register.passkeyLater", { default: "Not now" })}
      </Button>
    </div>
  );
};
