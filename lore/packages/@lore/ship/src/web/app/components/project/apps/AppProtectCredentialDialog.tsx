import { SecretRevealDialog } from "@alepha/ui";
import type { I18n } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";

export interface AppProtectCredential {
  username: string;
  password: string;
}

export interface AppProtectCredentialDialogProps {
  /**
   * The credential to show; the dialog is open while one is set.
   */
  credential?: AppProtectCredential;
  onClose: () => void;
}

/**
 * A protected copy's credential, in a dialog (#Q4795): the one opened by
 * **Show password**, and the one a first protect generated. The username and
 * the password are each copied on their own, since a browser's prompt asks
 * for them apart.
 */
const AppProtectCredentialDialog = (props: AppProtectCredentialDialogProps) => {
  const { tr } = useI18n<I18n, "en">();
  const credential = props.credential;

  return (
    <SecretRevealDialog
      open={!!credential}
      items={
        credential
          ? [
              {
                label: tr("app.settings.protect.username"),
                value: credential.username,
                copyLabel: tr("app.settings.protect.reveal.copyUsername"),
              },
              {
                label: tr("app.settings.protect.password"),
                value: credential.password,
                copyLabel: tr("app.settings.protect.reveal.copyPassword"),
              },
            ]
          : undefined
      }
      title={tr("app.settings.protect.reveal.title")}
      description={tr("app.settings.protect.reveal.description")}
      copiedMessage={tr("app.settings.protect.reveal.copied")}
      copyErrorMessage={true}
      doneLabel={tr("app.settings.protect.reveal.done")}
      dialogTestId="app-protect-credential-dialog"
      contentClassName="sm:max-w-md"
      onClose={props.onClose}
    />
  );
};

export default AppProtectCredentialDialog;
