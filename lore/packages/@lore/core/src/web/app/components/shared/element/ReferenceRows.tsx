import { useInject } from "alepha/react";

import { ElementReferenceRegistry } from "../../../registries/ElementReferenceRegistry.ts";
import JobReferenceRow from "./JobReferenceRow.tsx";
import ReferenceRow from "./ReferenceRow.tsx";
import WikiLinkHoverProvider from "./WikiLinkHoverProvider.tsx";

/**
 * One item to list: a registered reference kind and its number, or a job
 * and its id.
 */
export interface ReferenceItem {
  kind: string;
  id: string;
}

export interface ReferenceRowsProps {
  items: readonly ReferenceItem[];
  projectId: number;
  projectSlug: string;
  /**
   * Takes a plain click on a row, to open the item in an inspector pane.
   * Answers whether it did; the row is a link otherwise.
   */
  onReferenceClick?: (href: string) => boolean;
}

/**
 * Lore items as one framed list (#Q5992): a row each, with the reference,
 * the title, what is done and the status, read live. The whole row links to
 * the item and opens its hover card.
 *
 * Every row is given all the ids of its kind and reads them under one key:
 * one call a kind, however many rows.
 */
const ReferenceRows = (props: ReferenceRowsProps) => {
  const references = useInject(ElementReferenceRegistry);
  const kinds = references.kinds();
  const idsOf = (kind: string) => [
    ...new Set(props.items.filter((it) => it.kind === kind).map((it) => it.id)),
  ];
  return (
    <WikiLinkHoverProvider
      projectId={props.projectId}
      projectSlug={props.projectSlug}
      attachments={[]}
      className="@container min-w-0"
    >
      <ul
        className="bg-card border-border divide-border divide-y overflow-hidden rounded-md border text-xs"
        data-testid="reference-rows"
      >
        {props.items.map((item, index) => {
          const shared = {
            projectId: props.projectId,
            projectSlug: props.projectSlug,
            onReferenceClick: props.onReferenceClick,
          };
          const kind = kinds.find((it) => it.kind === item.kind);
          return (
            <li key={`${index}:${item.kind}:${item.id}`} className="min-w-0">
              {item.kind === "job" ? (
                <JobReferenceRow
                  {...shared}
                  id={item.id}
                  ids={idsOf(item.kind)}
                />
              ) : (
                <ReferenceRow
                  // Its kind carries the hook it calls.
                  key={kind ? item.kind : "unregistered"}
                  {...shared}
                  kind={kind}
                  name={item.kind}
                  number={Number(item.id)}
                  numbers={idsOf(item.kind).map(Number)}
                />
              )}
            </li>
          );
        })}
      </ul>
    </WikiLinkHoverProvider>
  );
};

export default ReferenceRows;
