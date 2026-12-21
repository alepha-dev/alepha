import { cn } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import type { ReactNode } from "react";

import { isPlainLeftClick } from "../../../hooks/useInspectorReference.ts";
import type {
  ReferenceProgress,
  ReferenceState,
} from "../../../registries/ElementReferenceRegistry.ts";

export interface ReferenceRowLineProps {
  kind: string;
  /**
   * What names the item: `#Q12`, or `job 1a2b3c4d`.
   */
  reference: string;
  title?: string;
  /**
   * Where the row links to, absent for an item that was not read.
   */
  href?: string;
  state?: ReferenceState;
  progress?: ReferenceProgress;
  /**
   * What stands at the status's place for an item that has none.
   */
  note?: string;
  loading?: boolean;
  failed?: boolean;
  onReferenceClick?: (href: string) => boolean;
}

/**
 * One row of `ReferenceRows` as drawn (#Q5992): the reference, the title,
 * what is done, the status. In a narrow list (a phone, the floating
 * assistant) the title takes the line under them, two at most.
 */
const ReferenceRowLine = (props: ReferenceRowLineProps) => {
  const { tr } = useI18n();
  const { href, state, progress } = props;
  const missing = !props.loading && !props.failed && !href;
  const className =
    "flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 px-2.5 py-1.5 @sm:flex-nowrap";

  const content: ReactNode = (
    <>
      <span
        className={cn(
          "mr-auto shrink-0 font-mono @sm:mr-0",
          href ? "text-link font-medium" : "text-muted-foreground",
        )}
      >
        {props.reference}
      </span>
      <span
        className={cn(
          "order-last line-clamp-2 min-w-0 basis-full break-words @sm:order-none @sm:line-clamp-1 @sm:flex-1",
          href ? "text-foreground" : "text-muted-foreground",
        )}
        title={props.title}
        data-testid="reference-row-title"
      >
        {missing
          ? tr("reference.row.notFound")
          : props.loading
            ? tr("folios.wikilink.loading")
            : props.title}
      </span>
      {progress && progress.total > 0 && (
        <span
          className="text-muted-foreground shrink-0 tabular-nums"
          data-testid="reference-row-progress"
        >
          {progress.completed}/{progress.total}
        </span>
      )}
      {state ? (
        <span
          data-testid="reference-row-state"
          data-tone={state.tone}
          className={cn(
            "shrink-0 rounded border px-1.5 text-[10px] leading-4",
            ReferenceRowLine.TONES[state.tone],
          )}
        >
          {state.label}
        </span>
      ) : (
        props.note && (
          <span className="text-muted-foreground shrink-0 text-[10px] leading-4">
            {props.note}
          </span>
        )
      )}
    </>
  );

  if (!href) {
    return (
      <div
        className={className}
        data-testid="reference-row"
        data-kind={props.kind}
      >
        {content}
      </div>
    );
  }
  return (
    <a
      href={href}
      className={cn(
        className,
        "hover:bg-hover focus-visible:ring-ring/50 outline-none focus-visible:ring-2 focus-visible:ring-inset",
      )}
      data-testid="reference-row"
      data-kind={props.kind}
      // Not taken here, the click is the router's, as every plain link's.
      onClick={(event) => {
        if (isPlainLeftClick(event) && props.onReferenceClick?.(href)) {
          event.preventDefault();
        }
      }}
    >
      {content}
    </a>
  );
};

/**
 * The pill of each tone, as a job's Lore cards draw theirs.
 */
ReferenceRowLine.TONES = {
  done: "border-success/40 text-success-text",
  active: "border-primary/40 text-primary",
  alert: "border-danger/40 text-danger-text",
  idle: "border-border text-muted-foreground",
} satisfies Record<ReferenceState["tone"], string>;

export default ReferenceRowLine;
