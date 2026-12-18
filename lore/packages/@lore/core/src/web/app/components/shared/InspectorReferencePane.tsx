import { Button, Tooltip, TooltipContent, TooltipTrigger } from "@alepha/ui";
import { useInject } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { ArrowLeft, ExternalLink, PanelRightClose } from "lucide-react";

import type { InspectorReference } from "../../atoms/inspectorReferenceAtom.ts";
import { isPlainLeftClick } from "../../hooks/useInspectorReference.ts";
import { ElementReferenceRegistry } from "../../registries/ElementReferenceRegistry.ts";

export interface InspectorReferencePaneProps {
  reference: InspectorReference;
  /**
   * Returns the inspector pane to whichever tab was shown before.
   */
  onBack: () => void;
  /**
   * Opens another `#Q`, `#F` or `#E` link clicked inside the read view.
   */
  onOpenReference?: (href: string) => boolean;
  /**
   * Collapses the inspector pane to its rail.
   */
  onClose?: () => void;
  closeLabel?: string;
}

/**
 * Read-only reference view docked inside the Chat or Agents inspector pane
 * (#Q5583). Replaces the pane's 44 px `PaneTabs` row with a matching 44 px
 * header (back arrow, monospace `#Q472` reference, Open link into Project mode,
 * and the pane's collapse button) over the kind's registered read `panel`.
 */
export const InspectorReferencePane = (props: InspectorReferencePaneProps) => {
  const { tr } = useI18n();
  const references = useInject(ElementReferenceRegistry);
  const { reference } = props;
  const entry = references.kinds().find((k) => k.kind === reference.kind);
  const Panel = entry?.panel;

  return (
    <div
      data-testid="inspector-reference-pane"
      data-reference-kind={reference.kind}
      data-reference-id={reference.id}
      className="flex h-full min-h-0 flex-col text-[13px]"
    >
      <header className="border-border flex h-11 shrink-0 items-center gap-1 border-b ps-2.25 pe-2">
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant="minimal"
                size="icon-sm"
                aria-label={tr("reference.panel.back")}
                data-testid="inspector-reference-back"
                onClick={props.onBack}
              />
            }
          >
            <ArrowLeft className="size-3.5" />
          </TooltipTrigger>
          <TooltipContent>{tr("reference.panel.back")}</TooltipContent>
        </Tooltip>
        <span
          data-testid="inspector-reference-label"
          className="text-foreground truncate font-mono text-xs font-medium"
        >
          {reference.label}
        </span>
        <div className="flex-1" />
        <Button
          variant="minimal"
          size="xs"
          href={reference.href}
          data-testid="inspector-reference-open"
          className="gap-1"
          onClick={(event) => {
            if (isPlainLeftClick(event)) {
              props.onBack();
            }
          }}
        >
          <ExternalLink className="size-3" />
          <span>{tr("reference.panel.open")}</span>
        </Button>
        {props.onClose && (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  variant="minimal"
                  size="icon-sm"
                  aria-label={props.closeLabel ?? tr("reference.panel.close")}
                  data-testid="inspector-reference-collapse"
                  onClick={props.onClose}
                />
              }
            >
              <PanelRightClose className="size-3.5" />
            </TooltipTrigger>
            <TooltipContent>
              {props.closeLabel ?? tr("reference.panel.close")}
            </TooltipContent>
          </Tooltip>
        )}
      </header>

      <div
        data-testid="inspector-reference-body"
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto py-3.5"
      >
        {Panel && (
          <Panel
            key={`${reference.kind}:${reference.id}`}
            projectId={reference.projectId}
            projectSlug={reference.projectSlug}
            id={reference.id}
            onOpenReference={props.onOpenReference}
          />
        )}
      </div>
    </div>
  );
};
