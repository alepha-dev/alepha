import { Button, TimeAgo } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { Check } from "lucide-react";
import type { ReactElement } from "react";

import type { FolioLastWrite } from "../../../../../api/schemas/folioLastWriteSchema.ts";
import { useFolioWriter } from "../useFolioWriter.ts";

export interface FolioSaveStatusProps {
  dirty: boolean;
  saving: boolean;
  /**
   * The last change the page knows of, its own saves aside.
   */
  lastWrite?: FolioLastWrite;
  /**
   * Whether this page saved since: what it shows is then its own.
   */
  savedHere: boolean;
  onOpenHistory: () => void;
}

/**
 * Whether the folio is saved, or who changed it last when it was not this
 * reader (#Q5960). Opens the History tab.
 */
const FolioSaveStatus = (props: FolioSaveStatusProps): ReactElement => {
  const { tr } = useI18n();
  const writer = useFolioWriter();
  const last = props.savedHere ? undefined : props.lastWrite;
  const other = last && !writer.isMe(last) ? last : undefined;
  const busy = props.dirty || props.saving;

  return (
    <Button
      type="button"
      size="xs"
      variant="minimal"
      className="text-muted-foreground min-w-0 font-normal"
      onClick={props.onOpenHistory}
      data-slot="folio-save-status"
    >
      {busy ? (
        <span>{tr("folios.status.saving")}</span>
      ) : other ? (
        <span className="truncate">
          {tr("folios.status.updated-by", { args: [writer.nameOf(other)] })}
          {", "}
          <TimeAgo value={other.at} />
        </span>
      ) : (
        <>
          <Check className="size-3.5" />
          {tr("folios.status.saved")}
        </>
      )}
    </Button>
  );
};

export default FolioSaveStatus;
