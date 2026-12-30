import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { z } from "alepha";
import { useForm, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import type { DragEvent } from "react";

import { DotenvParser } from "../../services/DotenvParser.ts";

export interface DotenvImportDialogProps {
  /** The form's id, and what the dialog's test ids start with. */
  id: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * The names already set, so the preview can say "replaced" rather than
   * "new".
   */
  taken: string[];
  /** The name a line is stored under; as written when absent. */
  nameOf?: (key: string) => string;
  /**
   * Why a line will not be sent, in words. The server refuses it on its own;
   * this only says so before the click.
   */
  refusalOf: (key: string, value: string) => string | undefined;
  loading: boolean;
  /** Sends the entries in one request; true once they are saved. */
  onImport: (
    entries: Array<{ key: string; value: string }>,
  ) => Promise<boolean>;
}

/**
 * Import a `.env` (#Q2468), into an app's copy or a stack's environment.
 *
 * Paste the text, or drop a file onto the field. The preview lists every key
 * as **new**, **replaced** or **refused**, with its line number, and one
 * Import button sends the new and replaced ones together.
 */
const DotenvImportDialog = (props: DotenvImportDialogProps) => {
  const { tr } = useI18n();
  const form = useForm({
    id: props.id,
    schema: z.object({ text: z.string().max(200_000) }),
    initialValues: { text: "" },
    handler: async () => {},
  });
  const text = String(useFormValues(form).text ?? "");

  const parsed = DotenvParser.parse(text);
  const taken = new Set(props.taken);
  const rows = parsed.entries.map((entry) => {
    const key = props.nameOf?.(entry.key) ?? entry.key;
    const reason = props.refusalOf(key, entry.value);
    const status: "new" | "replaced" | "refused" = reason
      ? "refused"
      : taken.has(key)
        ? "replaced"
        : "new";
    return { ...entry, key, status, reason };
  });
  const sendable = rows.filter((row) => row.status !== "refused");

  const submit = async () => {
    const saved = await props.onImport(
      sendable.map((row) => ({ key: row.key, value: row.value })),
    );
    if (saved) {
      form.reset();
      props.onOpenChange(false);
    }
  };

  // A dropped file fills the field with its text; the drop never navigates.
  const onDrop = (event: DragEvent<HTMLElement>) => {
    const file = event.dataTransfer.files?.[0];
    if (!file) {
      return;
    }
    event.preventDefault();
    void file.text().then((content) => form.input.text.set(content));
  };

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) form.reset();
        props.onOpenChange(open);
      }}
    >
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{tr("app.environment.import.title")}</DialogTitle>
          <DialogDescription>
            {tr("app.environment.import.description")}
          </DialogDescription>
        </DialogHeader>

        <Control
          input={form.input.text}
          area
          rows={10}
          placeholder={"STRIPE_SECRET_KEY=sk_live_...\nPUBLIC_URL=https://..."}
          inputProps={{
            className: "font-mono text-xs",
            onDragOver: (event: DragEvent<HTMLElement>) =>
              event.preventDefault(),
            onDrop,
            "data-testid": `${props.id}-text`,
          }}
        />

        {rows.length > 0 || parsed.errors.length > 0 ? (
          <ul
            className="flex max-h-56 flex-col gap-1 overflow-y-auto text-xs"
            data-testid={`${props.id}-preview`}
          >
            {rows.map((row) => (
              <li key={row.key} className="flex items-center gap-2">
                <Badge
                  variant={row.status === "refused" ? "destructive" : "tint"}
                >
                  {row.status === "new"
                    ? tr("app.environment.import.new")
                    : row.status === "replaced"
                      ? tr("app.environment.import.replaced")
                      : tr("app.environment.import.refused")}
                </Badge>
                <span className="font-mono">{row.key}</span>
                <span className="text-muted-foreground">
                  {tr("app.environment.import.line", {
                    args: [String(row.line)],
                  })}
                  {row.reason ? ` - ${row.reason}` : ""}
                  {parsed.duplicates.includes(row.key)
                    ? ` - ${tr("app.environment.import.duplicate")}`
                    : ""}
                </span>
              </li>
            ))}
            {parsed.errors.map((error) => (
              <li
                key={`error-${error.line}`}
                className="flex items-center gap-2"
              >
                <Badge variant="destructive">
                  {tr("app.environment.import.refused")}
                </Badge>
                <span className="text-muted-foreground">
                  {tr("app.environment.import.line", {
                    args: [String(error.line)],
                  })}{" "}
                  -{" "}
                  {tr(
                    error.reason === "unterminated"
                      ? "app.environment.import.unterminated"
                      : "app.environment.import.syntax",
                  )}
                </span>
              </li>
            ))}
          </ul>
        ) : null}

        <DialogFooter>
          <Button
            type="button"
            variant="outlined"
            onClick={() => props.onOpenChange(false)}
          >
            {tr("app.environment.import.cancel")}
          </Button>
          <Button
            type="button"
            disabled={sendable.length === 0}
            loading={props.loading}
            onClick={() => void submit()}
            data-testid={`${props.id}-submit`}
          >
            {tr("app.environment.import.submit", {
              args: [String(sendable.length)],
            })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default DotenvImportDialog;
