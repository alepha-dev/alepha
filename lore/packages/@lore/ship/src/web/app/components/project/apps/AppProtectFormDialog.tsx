import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { useForm, useFormState, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { Lock } from "lucide-react";

import { SITE_GATE_MIN_PASSWORD_LENGTH } from "../../../../../api/schemas/siteGatePassword.ts";
import { appProtectFormSchema } from "./appProtectFormSchema.ts";

export interface AppProtectFormDialogProps {
  /**
   * The username's placeholder: the project's slug, taken when it is empty.
   */
  defaultUsername: string;
  /**
   * Protects the copy. Resolves once it is protected; a rejection keeps the
   * dialog open with the server's words in it.
   */
  onProtect: (input: { username?: string; password?: string }) => Promise<void>;
  onOpenChange: (open: boolean) => void;
}

/**
 * The username and password that protect a copy (#Q5171), asked in a dialog
 * the section's **Protect the app** button opens rather than inline on the
 * page. Mounted only while open, so each opening starts empty. Cancel
 * changes nothing; a server error stays here, under the fields.
 */
const AppProtectFormDialog = (props: AppProtectFormDialogProps) => {
  const { tr } = useI18n();
  const form = useForm({
    id: "app-protect",
    schema: appProtectFormSchema,
    initialValues: { username: "", password: "" },
    handler: async (input) => {
      const username = input.username?.trim();
      await props.onProtect({
        ...(username ? { username } : {}),
        ...(input.password ? { password: input.password } : {}),
      });
      props.onOpenChange(false);
    },
    // Shown in the dialog below, not toasted over it.
    onError: () => {},
  });
  const { loading, error } = useFormState(form, ["loading", "error"]);
  const values = useFormValues(form);
  const password = values.password ?? "";

  return (
    <Dialog open onOpenChange={props.onOpenChange}>
      <DialogContent className="sm:max-w-md" data-testid="app-protect-dialog">
        <DialogHeader>
          <DialogTitle>{tr("app.settings.protect.title")}</DialogTitle>
          <DialogDescription>
            {tr("app.settings.protect.help")}
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void form.submit();
          }}
        >
          <Control
            input={form.input.username}
            label={tr("app.settings.protect.username")}
            placeholder={props.defaultUsername}
            autoComplete="off"
            disabled={loading}
          />
          <Control
            input={form.input.password}
            label={tr("app.settings.protect.password")}
            placeholder={tr("app.settings.protect.passwordPlaceholder")}
            password
            autoComplete="new-password"
            disabled={loading}
          />
          {error && !("path" in error && error.path) ? (
            <Alert variant="destructive" data-testid="app-protect-error">
              <AlertDescription>{error.message}</AlertDescription>
            </Alert>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outlined"
              disabled={loading}
              onClick={() => props.onOpenChange(false)}
            >
              {tr("common.cancel")}
            </Button>
            <Button
              type="submit"
              loading={loading}
              disabled={
                password.length > 0 &&
                password.length < SITE_GATE_MIN_PASSWORD_LENGTH
              }
            >
              <Lock className="size-4" />
              {tr("app.settings.protect.action")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

export default AppProtectFormDialog;
