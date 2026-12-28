import {
  HapticsProvider,
  type IdentitySheetName,
  NativeBrowserSignIn,
  NativeSignIn,
} from "@alepha/capacitor";
import type { SignedOutScreenProps } from "@lore/core/web";
import { useAction, useEvents, useInject } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useEffect, useState } from "react";

import { loreMobileClient } from "./loreMobileClient.ts";
import NativeStagePage from "./NativeStagePage.tsx";

export interface NativeSignedOutProps extends SignedOutScreenProps {}

/**
 * The app's first page, signed out: the companion, one line, and the ways in.
 *
 * One button opens Lore's own sign-in page in the phone's browser, which
 * comes back here signed in (`NativeBrowserSignIn`). Above it, one for each
 * of the phone's own sheets that the app was built with and this instance
 * takes (#Q6169); a sheet that cannot be shown after all opens the browser.
 */
const NativeSignedOut = (props: NativeSignedOutProps) => {
  const { tr } = useI18n();
  const browser = useInject(NativeBrowserSignIn);
  const haptics = useInject(HapticsProvider);
  const sheets = useInject(NativeSignIn);
  const [failed, setFailed] = useState(false);
  const [offered, setOffered] = useState<IdentitySheetName[]>([]);

  useEffect(() => {
    let shown = true;
    void sheets.available().then((names) => {
      if (shown) {
        setOffered(names);
      }
    });
    return () => {
      shown = false;
    };
  }, [sheets]);

  useEvents(
    {
      "capacitor:auth:browserReturned": ({ outcome }) =>
        setFailed(outcome === "failed"),
    },
    [],
  );

  const signIn = useAction(
    {
      handler: async () => {
        setFailed(false);
        void haptics.impact("light");
        await browser.signIn({
          clientId: loreMobileClient.clientId,
          redirect: props.redirect,
        });
      },
      onError: () => setFailed(true),
    },
    [browser, haptics, props.redirect],
  );

  const signInWith = useAction(
    {
      handler: async (_ctx, name: IdentitySheetName) => {
        setFailed(false);
        void haptics.impact("light");
        const outcome = await sheets.signIn(name, { redirect: props.redirect });
        if (outcome === "unavailable") {
          await browser.signIn({
            clientId: loreMobileClient.clientId,
            redirect: props.redirect,
          });
        }
      },
      onError: () => setFailed(true),
    },
    [sheets, browser, haptics, props.redirect],
  );
  const busy = signIn.loading || signInWith.loading;

  return (
    <NativeStagePage>
      <main className="lore-stage-welcome">
        <h1>{tr("home.welcome.title")}</h1>
        <div className="lore-stage-actions">
          {failed && <p role="alert">{tr("native.welcome.failed")}</p>}
          {offered.map((name) => (
            <button
              key={name}
              type="button"
              className="lore-stage-button"
              disabled={busy}
              onClick={() => void signInWith.run(name)}
            >
              {name === "apple"
                ? tr("native.welcome.apple")
                : tr("native.welcome.google")}
            </button>
          ))}
          <button
            type="button"
            className="lore-stage-button"
            data-quiet={offered.length > 0 || undefined}
            disabled={busy}
            onClick={() => void signIn.run()}
          >
            {offered.length > 0
              ? tr("native.welcome.other")
              : tr("home.sign-in")}
          </button>
        </div>
      </main>
    </NativeStagePage>
  );
};

export default NativeSignedOut;
