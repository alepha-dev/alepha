import { useI18n } from "alepha/react/i18n";
import { useMemo } from "react";

import {
  formatReference,
  isReferenceKind,
} from "../../../../../schemas/typedReference.ts";
import type {
  ElementReferenceKind,
  ElementReferenceRows,
} from "../../../registries/ElementReferenceRegistry.ts";
import ReferenceRowLine from "./ReferenceRowLine.tsx";

export interface ReferenceRowProps {
  /**
   * The registered kind, absent when no module registered it.
   */
  kind: ElementReferenceKind | undefined;
  /**
   * The kind's name as the item gave it.
   */
  name: string;
  number: number;
  /**
   * Every number of this kind the list shows, this one included.
   */
  numbers: readonly number[];
  projectId: number;
  projectSlug: string;
  onReferenceClick?: (href: string) => boolean;
}

/**
 * One item of a registered kind in `ReferenceRows` (#Q5992).
 */
const ReferenceRow = (props: ReferenceRowProps) => {
  const { tr } = useI18n();
  const { kind, name, number } = props;
  const token = (n: number) =>
    isReferenceKind(name) ? formatReference(name, n) : `${name} ${n}`;
  const element = useMemo(
    () => ({
      kind: "assistant" as const,
      projectId: props.projectId,
      projectSlug: props.projectSlug,
    }),
    [props.projectId, props.projectSlug],
  );
  // One or the other for the life of the row: a row is keyed by its kind,
  // and the kinds are frozen (see `ElementReferenceRegistry`).
  const read: ElementReferenceRows = kind?.useRows
    ? kind.useRows(props.projectId, props.numbers)
    : ReferenceRow.rowsOf(
        kind?.useReferences(
          element,
          props.numbers.map((n) => `[[${token(n)}]]`).join(" "),
          false,
        ),
      );
  const row = read.rows.find((it) => it.number === number);

  return (
    <ReferenceRowLine
      kind={name}
      reference={token(number)}
      title={row?.title}
      href={row && kind ? kind.href(props.projectSlug, row) : undefined}
      state={row?.state}
      progress={row?.progress}
      note={
        row && !row.state && isReferenceKind(name)
          ? tr(`folios.wikilink.kind.${name}`)
          : undefined
      }
      loading={!row && read.loading}
      failed={!row && read.failed}
      onReferenceClick={props.onReferenceClick}
    />
  );
};

/**
 * A kind with no rows of its own: its links' titles.
 */
ReferenceRow.rowsOf = (
  set: ReturnType<ElementReferenceKind["useReferences"]> | undefined,
): ElementReferenceRows => ({
  rows: set?.refs ?? [],
  loading: set?.pending ?? false,
});

export default ReferenceRow;
