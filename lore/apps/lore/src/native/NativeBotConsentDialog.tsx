import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@alepha/ui";
import { BotConsent } from "@lore/core/web";
import { useInject, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import type { NativeBotConsent } from "./NativeBotConsent.ts";
import { nativeBotConsentAtom } from "./nativeBotConsentAtom.ts";

/**
 * The question of `NativeBotConsent`: what is sent, to whom, and the policy
 * that says more.
 */
const NativeBotConsentDialog = () => {
  const { tr } = useI18n();
  const consent = useInject(BotConsent) as NativeBotConsent;
  const [open] = useStore(nativeBotConsentAtom);

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) consent.answer(false);
      }}
    >
      <AlertDialogContent data-testid="bot-consent">
        <AlertDialogHeader>
          <AlertDialogTitle>{tr("native.bots.title")}</AlertDialogTitle>
          <AlertDialogDescription>
            {tr("native.bots.description")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <a href="/privacy" className="text-sm underline underline-offset-4">
          {tr("native.bots.policy")}
        </a>
        <AlertDialogFooter>
          <AlertDialogCancel>{tr("native.bots.refuse")}</AlertDialogCancel>
          <AlertDialogAction onClick={() => consent.answer(true)}>
            {tr("native.bots.agree")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};

export default NativeBotConsentDialog;
