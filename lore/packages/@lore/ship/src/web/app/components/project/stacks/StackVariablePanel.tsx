import { Badge, Button, TimeAgo } from "@alepha/ui";
import { useRank } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { Trash2 } from "lucide-react";

import type { StackVariableResource } from "../../../../../api/schemas/stackVariableResourceSchema.ts";
import StackPanelSection from "./StackPanelSection.tsx";
import StackSidePanel from "./StackSidePanel.tsx";
import type { StackTarget } from "./stackTarget.ts";
import StackVariableForm from "./StackVariableForm.tsx";

export interface StackVariablePanelProps {
  target: StackTarget;
  /** The open variable; absent, the panel adds one. */
  name?: string;
  /** What is stored of it; absent while nobody has set it. */
  variable?: StackVariableResource;
  /** The newest revision's services that read it. */
  services: string[];
  serviceHref: (service: string) => string;
  /** The next deploy is refused without it. */
  missing: boolean;
  removing: boolean;
  onSaved: (name: string) => void;
  onRemove: () => void;
  onClose: () => void;
}

/**
 * One variable: a new value for it, the services that read it, and when it was
 * set. No value is ever shown, since the server answers none.
 */
const StackVariablePanel = (props: StackVariablePanelProps) => {
  const { tr } = useI18n();
  const { can } = useRank();
  const canWrite = can("deploy:manage");
  const { name, variable } = props;

  return (
    <StackSidePanel
      title={name ?? tr("stacks.variables.add")}
      width={432}
      onClose={props.onClose}
      meta={
        props.missing ? (
          <Badge variant="tint" tone="warning">
            {tr("stacks.variables.required")}
          </Badge>
        ) : null
      }
      actions={
        canWrite && variable ? (
          <Button
            size="sm"
            variant="minimal"
            intent="danger"
            loading={props.removing}
            onClick={props.onRemove}
            data-testid="stack-variable-remove"
          >
            <Trash2 className="size-3.5" />
            {tr("stacks.variables.remove")}
          </Button>
        ) : null
      }
      data-testid="stack-variable-panel"
    >
      <div
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scroll region must take focus for the keyboard to scroll it (WCAG 2.1.1); the lint rule does not know scroll containers
        tabIndex={0}
        className="focus-visible:ring-ring/50 min-h-0 flex-1 overflow-y-auto border-t outline-none focus-visible:ring-[3px] focus-visible:ring-inset"
      >
        {canWrite ? (
          <StackVariableForm
            target={props.target}
            name={name}
            replaces={Boolean(variable)}
            onSaved={props.onSaved}
            onCancel={props.onClose}
          />
        ) : null}
        {props.services.length > 0 ? (
          <StackPanelSection label={tr("stacks.variables.usedBy")}>
            <div className="flex flex-wrap gap-1.5">
              {props.services.map((service) => (
                <Link
                  key={service}
                  href={props.serviceHref(service)}
                  className="hover:bg-hover-weak max-w-full truncate rounded-md border px-2 py-0.5"
                >
                  {service}
                </Link>
              ))}
            </div>
          </StackPanelSection>
        ) : null}
        {name === undefined ? null : (
          <StackPanelSection label={tr("stacks.variables.set")}>
            <p>
              {variable ? (
                <TimeAgo value={variable.updatedAt} />
              ) : (
                tr("stacks.variables.never")
              )}
            </p>
          </StackPanelSection>
        )}
      </div>
    </StackSidePanel>
  );
};

export default StackVariablePanel;
