import * as React from "react";

void React;

import { useI18n } from "alepha/react/i18n";

import { SecretRevealDialog } from "../core/SecretRevealDialog.tsx";

export interface AdminKeysTokenDialogProps {
  /**
   * The freshly minted token, or `null` when the dialog is closed. The
   * server stores only a hash, so this dialog is the single moment the
   * token is ever readable.
   */
  token: string | null;
  onClose: () => void;
}

/**
 * One-time token reveal shown right after an API key is created.
 */
export const AdminKeysTokenDialog = (props: AdminKeysTokenDialogProps) => {
  const { tr } = useI18n();

  return (
    <SecretRevealDialog
      secret={props.token}
      title={tr("admin.keys.tokenTitle", { default: "API key created" })}
      description={tr("admin.keys.tokenDescription", {
        default:
          "Copy this token now: it is shown only once and cannot be recovered.",
      })}
      copyLabel={tr("admin.keys.copy", { default: "Copy" })}
      copyTooltip={tr("admin.keys.copy", { default: "Copy" })}
      copyErrorMessage={tr("admin.keys.copyFailed", {
        default: "Could not copy",
      })}
      doneLabel={tr("admin.keys.tokenDone", { default: "Done" })}
      onClose={props.onClose}
    />
  );
};
