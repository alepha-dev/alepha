import { Button } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { Clock, Info, Link2, List, type LucideIcon } from "lucide-react";
import type { ReactElement } from "react";

import type { FolioType } from "../../../../../../api/schemas/folioTypeSchema.ts";
import type { FolioInspectorTab } from "../inspector/FolioInspector.tsx";
import { folioInspectorTabs } from "../inspector/folioInspectorTabs.ts";

export interface FolioPhoneTabsProps {
  type?: FolioType;
  onOpen: (tab: FolioInspectorTab) => void;
}

const ICONS: Record<FolioInspectorTab, LucideIcon> = {
  outline: List,
  info: Info,
  history: Clock,
  links: Link2,
};

/**
 * The inspector's tabs at the bottom of a phone (#Q5966): each opens the
 * sheet on it.
 */
const FolioPhoneTabs = (props: FolioPhoneTabsProps): ReactElement => {
  const { tr } = useI18n();
  return (
    <div
      data-slot="folio-phone-tabs"
      className="border-border bg-card flex flex-none border-t pb-[env(safe-area-inset-bottom)]"
    >
      {folioInspectorTabs(props.type).map((tab) => {
        const Icon = ICONS[tab.id];
        return (
          <Button
            key={tab.id}
            type="button"
            variant="minimal"
            className="text-muted-foreground h-13 flex-1 gap-2 rounded-none text-[15px]"
            onClick={() => props.onOpen(tab.id)}
          >
            <Icon className="size-4" />
            {tr(tab.labelKey)}
          </Button>
        );
      })}
    </div>
  );
};

export default FolioPhoneTabs;
