import { KeyRound } from "lucide-react";
import type { ReactNode } from "react";

import { Alert, AlertDescription } from "../core/Alert.tsx";

export interface AccountPasskeyWaitingProps {
  /**
   * What the passkey is asked for.
   */
  children: ReactNode;
}

/**
 * The line a dialog shows while the browser's passkey prompt is open: the
 * wait may last minutes, and a password manager can show the prompt where it
 * is easy to miss. Mounted for the wait only, and announced when it appears.
 */
export const AccountPasskeyWaiting = (props: AccountPasskeyWaitingProps) => (
  <Alert role="status">
    <KeyRound className="size-4" />
    <AlertDescription>{props.children}</AlertDescription>
  </Alert>
);
