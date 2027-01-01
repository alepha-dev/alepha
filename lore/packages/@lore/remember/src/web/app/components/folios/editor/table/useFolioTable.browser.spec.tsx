import { MemberFeedHub } from "@lore/core/web";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { Alepha, AlephaError } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { currentUserAtom } from "alepha/security";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import type { FolioChangedFrame } from "../../../../../../api/schemas/folioChangedFrame.ts";
import type { FolioRowResource } from "../../../../../../api/schemas/folioRowResourceSchema.ts";
import { useFolioTable, type UseFolioTableResult } from "./useFolioTable.ts";

/**
 * One row on a server that checks versions, as `FolioTableRowService` does.
 */
class TableServer {
  row: FolioRowResource = {
    id: "00000000-0000-4000-8000-000000000001",
    number: 1,
    position: 1,
    version: 0,
    cells: { a: "", b: "", c: "" },
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "",
  };
  reads = 0;
  page?: string;
  /**
   * Runs once a read has taken its answer, before the page has it.
   */
  afterRead?: () => void;

  write(cells: Record<string, unknown>): FolioRowResource {
    this.row = {
      ...this.row,
      version: this.row.version + 1,
      cells: { ...this.row.cells, ...cells } as FolioRowResource["cells"],
    };
    return this.row;
  }
}

const server = { current: new TableServer() };

class TableLinkProvider extends LinkProvider {
  override client(): any {
    return {
      getFolioTable: async () => {
        server.current.reads += 1;
        const rows = [server.current.row];
        server.current.afterRead?.();
        return { columns: [], rows, view: { kind: "grid" } };
      },
      moveFolioRow: async () => ({ row: server.current.write({}) }),
      updateFolioRow: async (config: {
        body: {
          cells: Record<string, unknown>;
          version: number;
          page?: string;
        };
      }) => {
        server.current.page = config.body.page;
        if (config.body.version !== server.current.row.version) {
          throw Object.assign(new AlephaError("changed"), { status: 409 });
        }
        return { row: server.current.write(config.body.cells) };
      },
    };
  }
}

describe("useFolioTable (#Q6263)", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async () => {
    server.current = new TableServer();
    alepha = Alepha.create({ env: { LOG_LEVEL: "error" } })
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: TableLinkProvider })
      .with(AlephaReact);
    alepha.inject(MemberFeedHub);
    await alepha.start();
    alepha.store.set(currentUserAtom, { id: "me" });
    const table: { current?: UseFolioTableResult } = {};
    const Probe = () => {
      table.current = useFolioTable("f", 1);
      return null;
    };
    render(
      <AlephaContext.Provider value={alepha}>
        <Probe />
      </AlephaContext.Provider>,
    );
    await waitFor(() => expect(table.current?.rows).toHaveLength(1));
    return () => table.current!;
  };

  it("follows several of its own writes from a row opened before them", async () => {
    const table = await mount();
    const opened = table().rows[0];
    await act(async () => {
      await table().writeCell(opened, "a", "1");
    });
    const between = table().rows[0];
    await act(async () => {
      await table().writeCell(opened, "b", "2");
    });
    let result: string | undefined;
    await act(async () => {
      result = await table().writeCell(between, "c", "3");
    });
    expect(result).toBe("written");
    expect(server.current.row.cells).toEqual({ a: "1", b: "2", c: "3" });
  });

  it("refuses a row opened before a write made elsewhere, and keeps the typed value", async () => {
    const table = await mount();
    const opened = table().rows[0];
    await act(async () => {
      await table().writeCell(opened, "a", "1");
    });
    server.current.write({ b: "Mine" });
    await act(async () => {
      await table().reload();
    });
    let result: string | undefined;
    await act(async () => {
      result = await table().writeCell(opened, "b", "Theirs");
    });
    expect(result).toBe("conflict");
    expect(server.current.row.cells.b).toBe("Mine");
    expect(table().conflicts).toEqual([
      { rowNumber: 1, columnId: "b", value: "Theirs" },
    ]);

    // Written again from the row as it stands now, it lands.
    await act(async () => {
      result = await table().writeCell(table().rows[0], "b", "Theirs");
    });
    expect(result).toBe("written");
    expect(table().conflicts).toEqual([]);
  });

  it("follows its own move of the row, as no conflict", async () => {
    const table = await mount();
    const opened = table().rows[0];
    await act(async () => {
      await table().moveRow(1, { after: 2 });
    });
    let result: string | undefined;
    await act(async () => {
      result = await table().writeCell(opened, "a", "1");
    });
    expect(result).toBe("written");
  });

  it("writes a row a revert took back to a version this tab wrote over", async () => {
    const table = await mount();
    await act(async () => {
      await table().writeCell(table().rows[0], "a", "1");
    });
    server.current.row = {
      ...server.current.row,
      version: 0,
      createdAt: "2026-12-02T00:00:00.000Z",
    };
    await act(async () => {
      await table().reload();
    });
    let result: string | undefined;
    await act(async () => {
      result = await table().writeCell(table().rows[0], "a", "2");
    });
    expect(result).toBe("written");
  });

  /**
   * A live frame of this table, then long enough for the gathered read it
   * may ask for.
   */
  const push = async (frame: Partial<FolioChangedFrame> = {}) => {
    await act(async () => {
      alepha!.inject(MemberFeedHub).publish({
        kind: "folio.changed",
        data: { projectId: 1, folioId: "f", userId: "me", ...frame },
      });
    });
    // Apart: the read is asked for by an effect, which runs as `act` ends.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
  };

  const wroteOnce = async () => {
    const table = await mount();
    await act(async () => {
      await table().writeCell(table().rows[0], "a", "1");
    });
    expect(server.current.reads).toBe(1);
    return table;
  };

  it("does not read again for the echo of its own write (#Q6282)", async () => {
    await wroteOnce();
    expect(server.current.page).toBeTruthy();
    await push({ page: server.current.page });
    expect(server.current.reads).toBe(1);
  });

  it("shows a change made in another tab of the member right after its own write (#Q6282)", async () => {
    const table = await wroteOnce();
    server.current.write({ b: "Other tab" });
    await push({ page: "another-page" });
    expect(table().rows[0].cells).toEqual({ a: "1", b: "Other tab", c: "" });
    // The CLI and an agent sign no page.
    server.current.write({ b: "Agent" });
    await push({ machine: true });
    expect(table().rows[0].cells.b).toBe("Agent");
  });

  it("reads again on a mark of its own another member sent (#Q6282)", async () => {
    await wroteOnce();
    await push({ page: server.current.page, userId: "somebody" });
    expect(server.current.reads).toBe(2);
  });

  it("reads once more for a change heard as its read leaves (#Q6814)", async () => {
    const table = await wroteOnce();
    server.current.write({ b: "First" });
    server.current.afterRead = () => {
      server.current.afterRead = undefined;
      server.current.write({ b: "Second" });
      alepha!.inject(MemberFeedHub).publish({
        kind: "folio.changed",
        data: { projectId: 1, folioId: "f", userId: "me", page: "another" },
      });
    };
    await push({ page: "another" });
    await waitFor(() => expect(table().rows[0].cells.b).toBe("Second"));
    expect(server.current.reads).toBe(3);
  });

  it("reads again when the table is reverted, and not on a rename (#Q6282)", async () => {
    await wroteOnce();
    const updatedAt = "2026-12-03T00:00:00.000Z";
    await push({ updatedAt, tree: true });
    expect(server.current.reads).toBe(1);
    await push({ updatedAt, rows: true });
    expect(server.current.reads).toBe(2);
  });
});
