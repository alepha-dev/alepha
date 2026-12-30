import { Button, Sheet, SheetContent, SheetTitle } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { X } from "lucide-react";
import type { ReactNode } from "react";

import { useIsWide } from "./useIsWide.ts";

export interface StackSidePanelProps {
  title: string;
  /** Drawn before the title: a service's state dot. */
  leading?: ReactNode;
  /** Drawn after it: a state in words, a badge. */
  meta?: ReactNode;
  /** Its verbs, at the end of the title's row. */
  actions?: ReactNode;
  /** In pixels, beside the table; the sheet never goes past the screen. */
  width: number;
  onClose: () => void;
  children: ReactNode;
  "data-testid"?: string;
}

/**
 * What a row of a stack's table opens (#Q6640): a column beside the table
 * from `lg`, a sheet over it below. Services, deploys and variables share it.
 */
const StackSidePanel = (props: StackSidePanelProps) => {
  const { tr } = useI18n();
  const wide = useIsWide();

  const head = (title: ReactNode) => (
    <div className="flex min-h-14 flex-none items-center gap-2.5 ps-4 pe-3">
      {props.leading}
      {title}
      {props.meta}
      <div className="ms-auto flex flex-none items-center gap-1">
        {props.actions}
        <Button
          variant="minimal"
          size="icon-sm"
          aria-label={tr("stacks.panel.close")}
          onClick={props.onClose}
          data-testid="stack-panel-close"
        >
          <X className="size-4" />
        </Button>
      </div>
    </div>
  );

  if (!wide) {
    return (
      <Sheet open onOpenChange={(open) => !open && props.onClose()}>
        <SheetContent
          showCloseButton={false}
          className="gap-0 data-[side=end]:w-full data-[side=end]:sm:max-w-none"
          style={{ maxWidth: `min(100vw, ${props.width}px)` }}
          data-testid={props["data-testid"]}
        >
          {head(
            <SheetTitle className="truncate text-base">
              {props.title}
            </SheetTitle>,
          )}
          {props.children}
        </SheetContent>
      </Sheet>
    );
  }

  return (
    <aside
      aria-label={props.title}
      className="bg-card flex min-h-0 flex-none flex-col border-s text-sm"
      style={{ width: props.width }}
      data-testid={props["data-testid"]}
    >
      {head(
        <h2 className="truncate text-base font-semibold">{props.title}</h2>,
      )}
      {props.children}
    </aside>
  );
};

export default StackSidePanel;
