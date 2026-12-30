import { cn } from "@alepha/ui";
import { ChevronRight } from "lucide-react";
import { type ReactNode, useState } from "react";

import type { JobCiState } from "../../../../../../api/schemas/jobCiStepSchema.ts";
import { LiveFormat } from "../../../../services/LiveFormat.ts";
import JobRunMark from "../../../shared/live/JobRunMark.tsx";

export interface JobCiFoldProps {
  state: JobCiState;
  label: string;
  ms?: number;
  children: ReactNode;
}

/**
 * Rows that need no attention, behind one line.
 */
const JobCiFold = (props: JobCiFoldProps) => {
  const [open, setOpen] = useState(false);
  return (
    <li data-testid="job-ci-fold" data-state={props.state}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="text-muted-foreground hover:bg-hover-weak flex w-full items-center gap-2 px-2.5 py-1 text-left"
      >
        <JobRunMark state={props.state} />
        <span className="min-w-0 truncate">{props.label}</span>
        <ChevronRight
          aria-hidden="true"
          className={cn(
            "size-3 shrink-0 transition-transform",
            open && "rotate-90",
          )}
        />
        <span className="flex-1" />
        {props.ms !== undefined && props.ms >= 1000 && (
          <span className="shrink-0 font-mono text-[11px] tabular-nums">
            {LiveFormat.elapsed(props.ms)}
          </span>
        )}
      </button>
      {open && (
        <ol className="border-border ms-[17px] border-s ps-1.5">
          {props.children}
        </ol>
      )}
    </li>
  );
};

export default JobCiFold;
