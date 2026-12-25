import { render, waitFor } from "@testing-library/react";
import { Alepha, z } from "alepha";
import { AlephaContext } from "alepha/react";
import type { FormModel } from "alepha/react/form";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { setupJsdomMocks } from "alepha/testing/react";
import { type ReactNode, useLayoutEffect } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { DataTable } from "../DataTable.tsx";
import type { DataTableFilterFields } from "../dataTableTypes.ts";

interface Row {
  id: number;
  title: string;
}

const columns = {
  title: { label: "Title", cell: (r: Row) => r.title },
};

const fields = {
  scope: { schema: z.string(), label: "Scope" },
} satisfies DataTableFilterFields;

/**
 * A filter changed once the table is on screen and before its passive effects
 * ran (#Q6350) is reported, fetched with and stored like any other.
 */
describe("DataTable, a filter changed at once", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  it("is reported, refetched and stored", async () => {
    alepha = Alepha.create().with(AlephaReactRouter).with(AlephaReactI18n);
    await alepha.start();
    const seen: Array<Record<string, unknown>> = [];
    const fetched: unknown[] = [];
    const stored = new Map<string, unknown>();
    let form: FormModel<any> | undefined;

    // In a layout effect of the table's parent: after everything the table
    // does in its own commit, and before any passive effect.
    const FilterAtOnce = (props: { children: ReactNode }) => {
      useLayoutEffect(() => {
        form?.input.scope.set("b");
      }, []);
      return props.children;
    };

    render(
      <AlephaContext.Provider value={alepha}>
        <FilterAtOnce>
          <DataTable<Row, typeof fields>
            fetch={async (request: any) => {
              fetched.push(request);
              return { content: [], page: {} } as any;
            }}
            columns={columns}
            persistenceKey="early"
            persistenceStorage={{
              read: (_key, suffix) => stored.get(suffix),
              write: (_key, suffix, value) => void stored.set(suffix, value),
            }}
            filters={{
              fields,
              onChange: (values) => seen.push(values),
              render: (own) => {
                form = own as FormModel<any>;
                return null;
              },
            }}
          />
        </FilterAtOnce>
      </AlephaContext.Provider>,
    );

    expect(seen.at(-1)?.scope).toBe("b");
    expect(stored.get("filters")).toEqual({ scope: "b" });
    await waitFor(() => expect(fetched).toHaveLength(2));
  });
});
