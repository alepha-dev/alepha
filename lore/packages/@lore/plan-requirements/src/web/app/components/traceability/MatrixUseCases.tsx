import { useI18n } from "alepha/react/i18n";

import type {
  RequirementRow,
  RequirementUseCaseState,
} from "../../../../api/schemas/requirementRowSchema.ts";
import ReferenceLink from "../shared/ReferenceLink.tsx";

export interface MatrixUseCasesProps {
  useCases: RequirementRow["useCases"];
}

/**
 * The use cases verifying a requirement, each with its latest state: the
 * first {@link SHOWN}, then how many more. The detail pane names them all.
 */
const MatrixUseCases = (props: MatrixUseCasesProps) => {
  const { tr } = useI18n();
  const more = props.useCases.length - SHOWN;
  return (
    <span className="flex shrink-0 items-center gap-2.5 text-xs">
      {props.useCases.slice(0, SHOWN).map((it) => (
        <span key={it.number} className="flex items-center gap-1">
          <span
            className={`size-2.5 rounded-[3px] border ${DOT_CLASS[it.state]}`}
            role="img"
            aria-label={tr(STATE_LABEL_KEYS[it.state])}
            title={tr(STATE_LABEL_KEYS[it.state])}
            data-use-case={it.state}
          />
          <ReferenceLink kind="usecase" number={it.number} />
        </span>
      ))}
      {more > 0 ? <span className="text-muted-foreground">+{more}</span> : null}
    </span>
  );
};

export default MatrixUseCases;

const SHOWN = 6;

const DOT_CLASS: Record<RequirementUseCaseState, string> = {
  verified: "border-success bg-success",
  failing: "border-danger bg-danger",
  in_development: "border-primary/60 bg-primary/60",
  stale: "border-warning bg-success",
  never_run: "border-muted-foreground/60",
};

const STATE_LABEL_KEYS = {
  verified: "requirements.trace.cell.verified",
  failing: "requirements.trace.cell.failing",
  in_development: "requirements.trace.cell.in_development",
  stale: "requirements.trace.cell.stale",
  never_run: "requirements.trace.cell.never_run",
} as const;
