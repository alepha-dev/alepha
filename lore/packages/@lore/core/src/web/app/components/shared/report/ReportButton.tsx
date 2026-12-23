import {
  Button,
  type ButtonProps,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { Flag } from "lucide-react";
import { useState } from "react";

import type { ContentReportKind } from "../../../../../api/schemas/contentReportKindSchema.ts";
import ReportDialog from "./ReportDialog.tsx";

export interface ReportButtonProps {
  kind: ContentReportKind;
  /**
   * The message's id, or the comment's.
   */
  id: string;
  size?: ButtonProps["size"];
  className?: string;
}

/**
 * The flag that reports a message, a comment or a bot's answer. An icon, like
 * the actions it sits beside; its owner decides whose words show one, which
 * is never the reader's own.
 */
const ReportButton = (props: ReportButtonProps) => {
  const { tr } = useI18n();
  const [open, setOpen] = useState(false);
  const label = tr("report.action");

  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              type="button"
              variant="minimal"
              size={props.size ?? "icon-sm"}
              className={props.className}
              aria-label={label}
              data-testid="report-button"
              onClick={() => setOpen(true)}
            />
          }
        >
          <Flag className="size-3.5" aria-hidden="true" />
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
      {open && (
        <ReportDialog
          open
          onOpenChange={setOpen}
          kind={props.kind}
          id={props.id}
        />
      )}
    </>
  );
};

export default ReportButton;
