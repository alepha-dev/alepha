import { Button } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { ChevronLeft } from "lucide-react";
import type { ReactElement } from "react";

export interface FolioPhoneBackProps {
  href: string;
}

/**
 * One step up: from a folio to its directory, from a directory to its
 * parent.
 */
const FolioPhoneBack = (props: FolioPhoneBackProps): ReactElement => {
  const { tr } = useI18n();
  return (
    <Button
      size="icon"
      variant="minimal"
      aria-label={tr("folios.phone.back")}
      href={props.href}
      className="size-10"
    >
      <ChevronLeft className="size-5" />
    </Button>
  );
};

export default FolioPhoneBack;
