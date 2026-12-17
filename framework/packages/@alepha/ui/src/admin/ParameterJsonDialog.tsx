import * as React from "react";

void React;

import { useI18n } from "alepha/react/i18n";

import { CopyButton } from "../core/CopyButton.tsx";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../core/Dialog.tsx";

export interface ParameterJsonDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  content: unknown;
}

/**
 * Read-only dialog that pretty-prints a parameter version's content as JSON,
 * with a copy-to-clipboard button.
 */
export const ParameterJsonDialog = (props: ParameterJsonDialogProps) => {
  const { tr } = useI18n();
  const json = JSON.stringify(props.content ?? {}, null, 2);

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center justify-between gap-2 pe-6">
            <span className="truncate">{props.title}</span>
            <CopyButton
              value={json}
              variant="minimal"
              size="sm"
              className="h-7 px-2"
              errorMessage={tr("admin.parameters.copyFailed", {
                default: "Could not copy",
              })}
            >
              {tr("admin.parameters.copy", { default: "Copy" })}
            </CopyButton>
          </DialogTitle>
          <DialogDescription className="sr-only">
            {tr("admin.parameters.jsonDialogDescription", {
              default: "Raw JSON content of this parameter version.",
            })}
          </DialogDescription>
        </DialogHeader>
        <pre className="bg-muted max-h-[60vh] overflow-auto rounded-md p-3 font-mono text-xs leading-relaxed">
          {json}
        </pre>
      </DialogContent>
    </Dialog>
  );
};
