import { Button } from "@alepha/ui/view";
import { ExternalLink } from "lucide-react";

import { isWebAddress } from "./isWebAddress.ts";
import { useOpenLink } from "./useOpenLink.ts";

export interface OpenInLoreProps {
  /**
   * The page in Lore. Nothing is drawn without a full address.
   */
  url?: string;
}

/**
 * Opens the thing a view shows in Lore, or shows its address when the host
 * would not.
 */
export const OpenInLore = (props: OpenInLoreProps) => {
  const { url } = props;
  const link = useOpenLink();
  if (!isWebAddress(url)) {
    return null;
  }
  return (
    <>
      <Button size="sm" variant="outlined" onClick={() => link.open(url)}>
        <ExternalLink aria-hidden="true" />
        Open in Lore
      </Button>
      {link.refused && (
        <span className="text-muted-foreground min-w-0 text-xs break-all select-all">
          {link.refused}
        </span>
      )}
    </>
  );
};
