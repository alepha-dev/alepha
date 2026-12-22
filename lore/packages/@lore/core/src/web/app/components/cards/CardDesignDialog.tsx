import {
  Badge,
  Dialog,
  DialogContent,
  DialogTitle,
  Segmented,
} from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { Monitor, Smartphone } from "lucide-react";
import { useState } from "react";

import CardDesignCanvas from "./CardDesignCanvas.tsx";

export interface CardDesignDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  html: string;
}

/**
 * A mockup at full size (#Q5989), as a phone and as a desktop shows it. A
 * phone opens on the phone's width.
 */
const CardDesignDialog = (props: CardDesignDialogProps) => {
  const { tr } = useI18n();
  const [picked, setPicked] = useState<string>();
  const device =
    picked ??
    (props.open && window.innerWidth < CardDesignDialog.PHONE_BELOW
      ? "phone"
      : "desktop");
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent
        className="flex h-[90dvh] w-[min(1400px,calc(100vw-1.5rem))] max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-none"
        data-testid="card-design-dialog"
      >
        <div className="flex items-center gap-2 border-b py-2 pr-12 pl-3">
          <Badge variant="outline">{tr("card.design.label")}</Badge>
          <DialogTitle className="min-w-0 flex-1 truncate text-sm">
            {props.title}
          </DialogTitle>
          <Segmented
            size="sm"
            aria-label={tr("card.design.width")}
            value={device}
            onChange={setPicked}
            options={[
              {
                value: "phone",
                label: tr("card.design.phone"),
                icon: <Smartphone className="size-3.5" />,
              },
              {
                value: "desktop",
                label: tr("card.design.desktop"),
                icon: <Monitor className="size-3.5" />,
              },
            ]}
          />
        </div>
        <CardDesignCanvas
          title={props.title}
          html={props.html}
          width={CardDesignDialog.WIDTHS[device]!}
        />
      </DialogContent>
    </Dialog>
  );
};

/**
 * The widths a mockup is laid out at, in pixels.
 */
CardDesignDialog.WIDTHS = { phone: 390, desktop: 1280 } as Record<
  string,
  number
>;

/**
 * Below this window width the dialog opens on the phone's.
 */
CardDesignDialog.PHONE_BELOW = 768;

export default CardDesignDialog;
