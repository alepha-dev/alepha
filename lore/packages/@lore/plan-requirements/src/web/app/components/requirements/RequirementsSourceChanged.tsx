import { formatReference } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { ChevronRight } from "lucide-react";
import { useState } from "react";

import type { RequirementResource } from "../../../../api/schemas/requirementResourceSchema.ts";
import WarningNotice from "../shared/WarningNotice.tsx";

export interface RequirementsSourceChangedProps {
  /**
   * Requirements whose cited specification section was edited or removed since
   * they were last synced.
   */
  requirements: ReadonlyArray<
    Pick<RequirementResource, "number" | "statement">
  >;
  onSelect: (number: number) => void;
  onDismiss: () => void;
}

/**
 * The Requirements page's "Specification changed" band (#Q5594): mirrors
 * `PersonasToCover` — collapsed to one line with the count by default,
 * expandable to list and open each affected requirement, and dismissible for
 * the current page visit (neither fold nor dismissal is persisted).
 */
const RequirementsSourceChanged = (props: RequirementsSourceChangedProps) => {
  const { tr } = useI18n();
  const [open, setOpen] = useState(false);
  const count = props.requirements.length;

  return (
    <WarningNotice
      data-testid="source-changed-banner"
      onDismiss={props.onDismiss}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full flex-wrap items-center gap-x-2 text-start"
        data-testid="source-changed-toggle"
      >
        <ChevronRight
          className={`size-3.5 shrink-0 transition-transform ${open ? "rotate-90" : ""}`}
        />
        <span className="font-semibold">
          {tr("requirements.requirement.sourceChanged.title")}
        </span>
        <span className="text-muted-foreground">
          {tr(
            count === 1
              ? "requirements.requirement.sourceChanged.count.one"
              : "requirements.requirement.sourceChanged.count",
            { args: [String(count)] },
          )}
        </span>
      </button>
      {open ? (
        <ul
          className="mt-2 flex max-h-60 list-disc flex-col gap-1 overflow-y-auto ps-9"
          data-testid="source-changed-list"
        >
          {props.requirements.map((requirement) => (
            <li key={requirement.number}>
              <button
                type="button"
                className="text-start hover:underline"
                onClick={() => props.onSelect(requirement.number)}
              >
                {formatReference("requirement", requirement.number)}{" "}
                {requirement.statement}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </WarningNotice>
  );
};

export default RequirementsSourceChanged;
