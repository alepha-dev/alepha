import { CryptoProvider } from "alepha/crypto";
import {
  useAction,
  useClient,
  useInject,
  useQuery,
  useStore,
} from "alepha/react";
import { currentUserAtom } from "alepha/security";
import { useEffect, useRef, useState } from "react";

import type { FolioTableController } from "../../../../../../api/controllers/FolioTableController.ts";
import type { FolioCellValue } from "../../../../../../api/schemas/folioCellValueSchema.ts";
import type { FolioColumnOperation } from "../../../../../../api/schemas/folioColumnOperationSchema.ts";
import type { FolioColumnResource } from "../../../../../../api/schemas/folioColumnResourceSchema.ts";
import type { FolioRowResource } from "../../../../../../api/schemas/folioRowResourceSchema.ts";
import type { FolioTableView } from "../../../../../../api/schemas/folioTableViewSchema.ts";
import { useCoalescedRead } from "../../useCoalescedRead.ts";
import { useFolioChanged } from "../../useFolioChanged.ts";

/**
 * A cell whose write was refused because its row changed since it was read
 * (409): the row is reloaded and the value the person typed is kept here,
 * marked, so nothing typed is lost.
 */
export interface FolioCellConflict {
  rowNumber: number;
  columnId: string;
  value: string;
}

/**
 * What became of a cell's write: `conflict` when its row changed since it
 * was read (the typed value is in `conflicts`), `failed` for any other
 * refusal, which the app's error toast reports.
 */
export type FolioCellWrite = "written" | "conflict" | "failed";

export interface UseFolioTableResult {
  loading: boolean;
  columns: FolioColumnResource[];
  rows: FolioRowResource[];
  conflicts: FolioCellConflict[];
  /**
   * How the folio is read (#Q3518): grid or calendar, which is the folio's
   * type (#Q3717), and the columns a calendar reads.
   */
  view: FolioTableView;
  /**
   * True while any write is in flight: every control of the grid that
   * writes is disabled on it, page-wide.
   */
  writing: boolean;
  writeCell: (
    row: FolioRowResource,
    columnId: string,
    value: FolioCellValue | string,
  ) => Promise<FolioCellWrite>;
  writeCells: (
    edits: Array<{
      row: FolioRowResource;
      cells: Record<string, FolioCellValue | string>;
    }>,
  ) => Promise<void>;
  addRows: (
    rows: Array<{ cells: Record<string, unknown>; after?: number }>,
  ) => Promise<FolioRowResource[]>;
  deleteRows: (numbers: number[]) => Promise<void>;
  moveRow: (
    number: number,
    to: { before?: number; after?: number },
  ) => Promise<void>;
  setColumns: (operations: FolioColumnOperation[]) => Promise<boolean>;
  retypePreview: (
    columnId: string,
    type: FolioColumnResource["type"],
  ) => Promise<number>;
  dismissConflict: (rowNumber: number, columnId: string) => void;
  reload: () => Promise<void>;
}

/**
 * A table folio's columns and rows for the grid (#Q3516): one read of the
 * whole table (2,000 rows at most), then every write answers what it wrote
 * and is merged in place, so the grid never re-reads after a write.
 */
export const useFolioTable = (
  folioId: string,
  projectId?: number,
): UseFolioTableResult => {
  const api = useClient<FolioTableController>();
  const [columns, setColumnsState] = useState<FolioColumnResource[]>([]);
  const [rows, setRows] = useState<FolioRowResource[]>([]);
  const [conflicts, setConflicts] = useState<FolioCellConflict[]>([]);
  const [view, setViewState] = useState<FolioTableView>({ kind: "grid" });

  const cryptoProvider = useInject(CryptoProvider);
  const [me] = useStore(currentUserAtom);
  // This page's own mark, sent with every write and named back by its live
  // frame. `randomText` needs no secure context, as a self-hosted Lore over
  // plain http has none.
  const [page] = useState(() => cryptoProvider.randomText(16));
  const writes = useRef(0);
  const noteWrite = () => {
    writes.current += 1;
  };

  const query = useQuery(
    {
      key: ["folio-table", folioId],
      handler: async () => {
        // A write that lands while the table is read would be undone on
        // screen by the older answer: read once more.
        const started = writes.current;
        const read = () =>
          api.getFolioTable({
            params: { id: folioId },
            query: { limit: 2000 },
          });
        const table = await read();
        return writes.current === started ? table : read();
      },
    },
    [api, folioId],
  );

  // A fresh read replaces the local copy, synced during render rather than
  // from an effect, so the two never disagree for a frame.
  const [loaded, setLoaded] = useState<typeof query.data>(undefined);
  if (query.data && query.data !== loaded) {
    setLoaded(query.data);
    setColumnsState(query.data.columns);
    setRows(query.data.rows);
    setViewState(query.data.view);
  }

  // What each version of a row became when this tab wrote over it. A cell is
  // written against the row as it was when its editor opened, which this
  // tab's own writes may have left behind since, one or several of them; sent
  // as it is, it would be a conflict with the tab itself. Only this tab's
  // writes are followed: one made elsewhere in between has no entry, so it
  // stays a conflict. Keyed by `createdAt` too: a revert writes the rows anew,
  // and theirs are other versions.
  const versions = useRef(new Map<string, number>());
  const versionKey = (row: FolioRowResource, version: number) =>
    `${row.id}:${row.createdAt}:${version}`;
  // Cell writes run one after another: `useAction` refuses a run while one
  // is in flight, and a second cell committed before the first answered
  // would otherwise be dropped without a word.
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const enqueue = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.current.then(work, work);
    queue.current = next.catch(() => undefined);
    return next;
  };
  const latest = (row: FolioRowResource): FolioRowResource => {
    let version = row.version;
    for (;;) {
      const next = versions.current.get(versionKey(row, version));
      if (next === undefined || next <= version) return { ...row, version };
      version = next;
    }
  };
  const wrote = (sent: FolioRowResource, answer: FolioRowResource) =>
    versions.current.set(versionKey(sent, sent.version), answer.version);

  const merge = (written: FolioRowResource[]) => {
    setRows((current) => {
      const byNumber = new Map(written.map((row) => [row.number, row]));
      const kept = current.map((row) => byNumber.get(row.number) ?? row);
      const known = new Set(current.map((row) => row.number));
      return [...kept, ...written.filter((row) => !known.has(row.number))];
    });
  };

  const status = (error: unknown): number | undefined =>
    typeof error === "object" && error !== null
      ? ((error as { status?: number }).status ??
        (error as { data?: { status?: number } }).data?.status)
      : undefined;

  const writeCellAction = useAction<
    [row: FolioRowResource, columnId: string, value: unknown],
    boolean
  >(
    {
      handler: async (_ctx, base, columnId, value) => {
        noteWrite();
        const row = latest(base);
        try {
          const answer = await api.updateFolioRow(
            {
              params: { id: folioId, number: row.number },
              body: {
                cells: { [columnId]: value },
                version: row.version,
                page,
              },
            },
            {
              rules: {
                "ui.repeated-action": {
                  enabled: false,
                  reason:
                    "interactive spreadsheet cell edits write one row per committed cell",
                },
              },
            },
          );
          wrote(row, answer.row);
          merge([answer.row]);
          setConflicts((current) =>
            current.filter(
              (it) =>
                !(it.rowNumber === row.number && it.columnId === columnId),
            ),
          );
          return true;
        } catch (error) {
          // The row or the column is gone: stop showing it.
          if (status(error) === 404) void query.refetch();
          if (status(error) !== 409) throw error;
          // The row moved under us: reload it, keep what was typed.
          const table = await api.getFolioTable({
            params: { id: folioId },
            query: { limit: 2000 },
          });
          setRows(table.rows);
          setConflicts((current) => [
            ...current.filter(
              (it) =>
                !(it.rowNumber === row.number && it.columnId === columnId),
            ),
            {
              rowNumber: row.number,
              columnId,
              value:
                value === null || value === undefined
                  ? ""
                  : typeof value === "object"
                    ? JSON.stringify(value)
                    : String(value as string | number | boolean),
            },
          ]);
          return false;
        }
      },
    },
    [api, folioId],
  );

  const writeCellsAction = useAction<
    [
      edits: Array<{
        row: FolioRowResource;
        cells: Record<string, unknown>;
      }>,
    ],
    void
  >(
    {
      handler: async (_ctx, edits) => {
        noteWrite();
        const written: FolioRowResource[] = [];
        for (const edit of edits) {
          const row = latest(edit.row);
          const answer = await api.updateFolioRow(
            {
              params: { id: folioId, number: row.number },
              body: { cells: edit.cells, version: row.version, page },
            },
            {
              rules: {
                "ui.repeated-action": {
                  enabled: false,
                  reason:
                    "multi-cell paste writes one optimistic-concurrency update per affected row",
                },
              },
            },
          );
          wrote(row, answer.row);
          written.push(answer.row);
        }
        merge(written);
      },
    },
    [api, folioId],
  );

  const addRowsAction = useAction<
    [rows: Array<{ cells: Record<string, unknown>; after?: number }>],
    FolioRowResource[]
  >(
    {
      handler: async (_ctx, input) => {
        noteWrite();
        const answer = await api.addFolioRows({
          params: { id: folioId },
          body: { rows: input, page },
        });
        merge(answer.rows);
        return answer.rows;
      },
    },
    [api, folioId],
  );

  const deleteRowsAction = useAction<[numbers: number[]], void>(
    {
      handler: async (_ctx, numbers) => {
        noteWrite();
        const answer = await api.deleteFolioRows({
          params: { id: folioId },
          body: { numbers, page },
        });
        const gone = new Set(answer.deleted);
        setRows((current) => current.filter((row) => !gone.has(row.number)));
      },
    },
    [api, folioId],
  );

  const moveRowAction = useAction<
    [number: number, to: { before?: number; after?: number }],
    void
  >(
    {
      handler: async (_ctx, number, to) => {
        noteWrite();
        const answer = await api.moveFolioRow({
          params: { id: folioId, number },
          body: { ...to, page },
        });
        // A move bumps the version by one, from whatever the server held.
        wrote({ ...answer.row, version: answer.row.version - 1 }, answer.row);
        merge([answer.row]);
      },
    },
    [api, folioId],
  );

  const setColumnsAction = useAction<
    [operations: FolioColumnOperation[]],
    void
  >(
    {
      handler: async (_ctx, operations) => {
        noteWrite();
        const answer = await api.setFolioColumns({
          params: { id: folioId },
          body: { operations, page },
        });
        setColumnsState(answer.columns);
        // A retype, an addition or a removal changes how rows read and
        // which columns a calendar can use: re-read once.
        if (operations.some((op) => op.op !== "rename" && op.op !== "move")) {
          const table = await api.getFolioTable({
            params: { id: folioId },
            query: { limit: 2000 },
          });
          setRows(table.rows);
          setViewState(table.view);
        }
      },
    },
    [api, folioId],
  );

  const previewAction = useAction<
    [columnId: string, type: FolioColumnResource["type"]],
    number
  >(
    {
      handler: async (_ctx, columnId, type) =>
        (
          await api.previewFolioColumnRetype({
            params: { id: folioId, column: columnId },
            query: { type },
          })
        ).lost,
    },
    [api, folioId],
  );

  const writing =
    writeCellAction.loading ||
    writeCellsAction.loading ||
    addRowsAction.loading ||
    deleteRowsAction.loading ||
    moveRowAction.loading ||
    setColumnsAction.loading;

  // Rows written elsewhere (#Q5959): read again once nothing of this tab's
  // is in flight. A frame that answers this page's own write is dropped: it
  // carries this page's mark, and another tab of the same member has its own.
  // One about the folio's own row alone (a title) moved no row.
  //
  // Counted, not flagged: a frame that came after a read was sent, and before
  // React drew what sending it changed, found the flag still up, so nothing
  // asked for the read it was owed and the row stayed until a reload (#Q6814).
  const heard = useRef(0);
  const read = useRef(0);
  const [behind, setBehind] = useState(0);
  const readAgain = useCoalescedRead(() => {
    read.current = heard.current;
    void query.refetch();
  });
  useFolioChanged(projectId, (frame) => {
    if (
      frame &&
      (frame.folioId !== folioId || (frame.updatedAt && !frame.rows))
    )
      return;
    const echo =
      frame !== undefined && frame.page === page && frame.userId === me?.id;
    if (echo) return;
    heard.current += 1;
    setBehind(heard.current);
  });
  useEffect(() => {
    if (behind > read.current && !writing) readAgain();
  }, [behind, writing, readAgain]);

  return {
    loading: query.loading && !query.data,
    columns,
    rows,
    conflicts,
    view,
    writing,
    writeCell: async (row, columnId, value) => {
      const result = await enqueue(() =>
        writeCellAction.run(row, columnId, value),
      );
      if (!result.ok) return "failed";
      return result.value ? "written" : "conflict";
    },
    writeCells: async (edits) => {
      await enqueue(() => writeCellsAction.run(edits));
    },
    addRows: async (input) => {
      const result = await addRowsAction.run(input);
      return result.ok ? result.value : [];
    },
    deleteRows: async (numbers) => {
      await deleteRowsAction.run(numbers);
    },
    moveRow: async (number, to) => {
      await moveRowAction.run(number, to);
    },
    setColumns: async (operations) => {
      const result = await setColumnsAction.run(operations);
      return result.ok;
    },
    retypePreview: async (columnId, type) => {
      const result = await previewAction.run(columnId, type);
      return result.ok ? result.value : 0;
    },
    dismissConflict: (rowNumber, columnId) =>
      setConflicts((current) =>
        current.filter(
          (it) => !(it.rowNumber === rowNumber && it.columnId === columnId),
        ),
      ),
    reload: async () => {
      await query.refetch();
    },
  };
};
