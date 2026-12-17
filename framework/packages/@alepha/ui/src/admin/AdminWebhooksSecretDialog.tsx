import * as React from "react";

void React;

import { useI18n } from "alepha/react/i18n";

import { SecretRevealDialog } from "../core/SecretRevealDialog.tsx";

export interface AdminWebhooksSecretDialogProps {
  /**
   * The signing secret just created or rotated, or `null` when closed. The
   * server keeps it encrypted and never shows it again.
   */
  secret: string | null;
  onClose: () => void;
}

/**
 * One-time reveal of a webhook endpoint's signing secret, after creation or
 * rotation. Closing needs the button: a click outside or Escape does not
 * dismiss it, so the secret is not lost by accident.
 */
export const AdminWebhooksSecretDialog = (
  props: AdminWebhooksSecretDialogProps,
) => {
  const { tr } = useI18n();

  return (
    <SecretRevealDialog
      secret={props.secret}
      dismissible={false}
      secretTestId="webhook-secret"
      title={tr("admin.webhooks.secretTitle", { default: "Signing secret" })}
      description={tr("admin.webhooks.secretDescription", {
        default:
          "Copy this secret into the receiver now: it will not be shown again.",
      })}
      copyLabel={tr("admin.webhooks.copy", { default: "Copy" })}
      copyErrorMessage={tr("admin.webhooks.copyFailed", {
        default: "Could not copy",
      })}
      doneLabel={tr("admin.webhooks.secretDone", {
        default: "I have copied it",
      })}
      onClose={props.onClose}
    />
  );
};
