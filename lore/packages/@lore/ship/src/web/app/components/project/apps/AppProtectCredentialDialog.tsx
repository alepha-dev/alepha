import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  useToast,
} from "@alepha/ui";
import type { I18n } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { Copy } from "lucide-react";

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
  const toaster = useToast();
  const credential = props.credential;

  const copy = async (value: string) => {
    // The toast only after the write resolved: the clipboard call rejects on
    // an insecure context.
    try {
      await navigator.clipboard.writeText(value);
      toaster.success(tr("app.settings.protect.reveal.copied"));
    } catch (error) {
      toaster.error(error instanceof Error ? error.message : String(error));
    }
  };

  const line = (label: string, value: string, copyLabel: string) => (
    <div className="flex flex-col gap-1">
      <span className="text-muted-foreground text-xs">{label}</span>
      <div className="flex items-center gap-2">
        <code className="bg-muted grow overflow-x-auto rounded px-2 py-1 font-mono text-xs">
          {value}
        </code>
        <Button
          size="sm"
          variant="outlined"
          aria-label={copyLabel}
          onClick={() => void copy(value)}
        >
          <Copy className="size-4" />
        </Button>
      </div>
    </div>
  );

  return (
    <Dialog
      open={!!credential}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent
        className="sm:max-w-md"
        data-testid="app-protect-credential-dialog"
      >
        <DialogHeader>
          <DialogTitle>{tr("app.settings.protect.reveal.title")}</DialogTitle>
          <DialogDescription>
            {tr("app.settings.protect.reveal.description")}
          </DialogDescription>
        </DialogHeader>
        {credential ? (
          <div className="flex flex-col gap-3">
            {line(
              tr("app.settings.protect.username"),
              credential.username,
              tr("app.settings.protect.reveal.copyUsername"),
            )}
            {line(
              tr("app.settings.protect.password"),
              credential.password,
              tr("app.settings.protect.reveal.copyPassword"),
            )}
          </div>
        ) : null}
        <DialogFooter>
          <Button onClick={props.onClose}>
            {tr("app.settings.protect.reveal.done")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default AppProtectCredentialDialog;
