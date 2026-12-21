import { HapticsProvider, NativeBrowserSignIn } from "@alepha/capacitor";
import type { SignedOutScreenProps } from "@lore/core/web";
import { useAction, useEvents, useInject } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useState } from "react";

import { loreMobileClient } from "./loreMobileClient.ts";
import NativeStagePage from "./NativeStagePage.tsx";

export interface NativeSignedOutProps extends SignedOutScreenProps {}

/**
 * The app's first page, signed out: the companion, one line, one button.
 *
 * The button opens Lore's own sign-in page in the phone's browser, which
 * comes back here signed in (`NativeBrowserSignIn`).
 */
const NativeSignedOut = (props: NativeSignedOutProps) => {
  const { tr } = useI18n();
  const browser = useInject(NativeBrowserSignIn);
  const haptics = useInject(HapticsProvider);
  const [failed, setFailed] = useState(false);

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

  return (
    <NativeStagePage>
      <main className="lore-stage-welcome">
        <h1>{tr("home.welcome.title")}</h1>
        <div className="lore-stage-actions">
          {failed && <p role="alert">{tr("native.welcome.failed")}</p>}
          <button
            type="button"
            className="lore-stage-button"
            disabled={signIn.loading}
            onClick={() => void signIn.run()}
          >
            {tr("home.sign-in")}
          </button>
        </div>
      </main>
    </NativeStagePage>
  );
};

export default NativeSignedOut;
