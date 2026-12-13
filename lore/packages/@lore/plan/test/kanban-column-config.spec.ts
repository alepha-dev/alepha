import type { Project } from "@lore/core/schemas";
import { describe, expect, it } from "vitest";

import { KanbanColumnConfig } from "../src/schemas/index.ts";

const LABELS = { draft: "Draft", todo: "To do", completed: "Completed" };

const project = (
  kanbanColumns: string[],
  kanbanColumnConfig?: Project["kanbanColumnConfig"],
): Pick<Project, "kanbanColumns" | "kanbanColumnConfig"> => ({
  kanbanColumns,
  kanbanColumnConfig,
});

describe("KanbanColumnConfig", () => {
  const config = new KanbanColumnConfig();

  /**
   * The compatibility claim that let this ship as a bare additive column:
   * a project that has configured nothing must render precisely the board
   * it rendered before #1227, with Draft in front of it since #E178.
   */
  describe("a project with no config", () => {
    it("resolves to Draft, To do, its columns and Completed", () => {
      const columns = config.resolve(project(["In Progress"]), LABELS);
      expect(columns.map((c) => [c.name, c.status, c.synthesized])).toEqual([
        ["Draft", "draft", true],
        ["To do", "todo", true],
        ["In Progress", "in_progress", false],
        ["Completed", "completed", true],
      ]);
    });

    it("treats every configured column as accepted", () => {
      const columns = config.resolve(project(["Doing", "Review"]), LABELS);
      expect(columns.filter((c) => c.status === "in_progress")).toHaveLength(2);
      expect(columns).toHaveLength(5);
    });
  });

  /**
   * The point of the quest: the frame stops being hardcoded.
   */
  describe("columns carrying a status", () => {
    it("lets a project have two done-ish columns", () => {
      const columns = config.resolve(
        project(["Doing", "Shipped", "Archived"], {
          Shipped: { status: "completed" },
          Archived: { status: "completed" },
        }),
        LABELS,
      );
      // Both done columns, and NO synthesized Completed on the end.
      expect(columns.filter((c) => c.status === "completed")).toHaveLength(2);
      expect(columns.some((c) => c.synthesized && c.name === "Completed")).toBe(
        false,
      );
    });

    it("lets a project replace the synthesized New lane", () => {
      const columns = config.resolve(
        project(["Backlog", "Doing"], { Backlog: { status: "todo" } }),
        LABELS,
      );
      expect(columns[1].name).toBe("Backlog");
      expect(columns[1].synthesized).toBe(false);
      expect(columns.some((c) => c.synthesized && c.name === "To do")).toBe(
        false,
      );
    });

    it("still synthesizes the end a project has not named", () => {
      const columns = config.resolve(
        project(["Backlog", "Doing"], { Backlog: { status: "todo" } }),
        LABELS,
      );
      const last = columns[columns.length - 1];
      expect(last.name).toBe("Completed");
      expect(last.synthesized).toBe(true);
    });

    it("keeps the configured order", () => {
      const columns = config.resolve(
        project(["Doing", "Review", "Shipped"], {
          Shipped: { status: "completed" },
        }),
        LABELS,
      );
      expect(columns.map((c) => c.name)).toEqual([
        "Draft",
        "To do",
        "Doing",
        "Review",
        "Shipped",
      ]);
    });
  });

  /**
   * The rule decided in #E178's review (item 10): Draft is synthesized like
   * To do and Completed, in first position, only when no configured column
   * carries `draft`.
   */
  describe("the draft lane", () => {
    it("is synthesized first, before To do, when no column carries draft", () => {
      const columns = config.resolve(
        project(["Backlog", "Doing"], { Backlog: { status: "todo" } }),
        LABELS,
      );
      expect(columns.map((c) => [c.name, c.status, c.synthesized])).toEqual([
        ["Draft", "draft", true],
        ["Backlog", "todo", false],
        ["Doing", "in_progress", false],
        ["Completed", "completed", true],
      ]);
    });

    it("is the project's own where it put it, and none is synthesized", () => {
      const columns = config.resolve(
        project(["Doing", "Ideas", "Review"], { Ideas: { status: "draft" } }),
        LABELS,
      );
      expect(columns.map((c) => [c.name, c.status, c.synthesized])).toEqual([
        ["To do", "todo", true],
        ["Doing", "in_progress", false],
        ["Ideas", "draft", false],
        ["Review", "in_progress", false],
        ["Completed", "completed", true],
      ]);
    });

    it("carries the label it was given", () => {
      const columns = config.resolve(project(["Doing"]), {
        ...LABELS,
        draft: "Brouillon",
      });
      expect(columns[0]).toEqual({
        name: "Brouillon",
        status: "draft",
        synthesized: true,
      });
    });
  });

  describe("WIP limits", () => {
    it("carries a limit through to the resolved column", () => {
      const columns = config.resolve(
        project(["Doing"], { Doing: { wipLimit: 3 } }),
        LABELS,
      );
      expect(columns.find((c) => c.name === "Doing")?.wipLimit).toBe(3);
    });

    it("leaves synthesized columns without one", () => {
      const columns = config.resolve(
        project(["Doing"], { Doing: { wipLimit: 3 } }),
        LABELS,
      );
      expect(
        columns.filter((c) => c.synthesized).every((c) => !c.wipLimit),
      ).toBe(true);
    });
  });

  /**
   * The config is keyed by name, so it can outlive the column it describes.
   */
  describe("a stale entry", () => {
    it("is inert rather than producing a column", () => {
      const columns = config.resolve(
        project(["Doing"], { Deleted: { status: "completed", wipLimit: 9 } }),
        LABELS,
      );
      expect(columns.map((c) => c.name)).toEqual([
        "Draft",
        "To do",
        "Doing",
        "Completed",
      ]);
    });
  });

  /**
   * The column's dot colour (#1511), added so a column can be recoloured
   * from the board itself.
   *
   * A token from the project-wide palette rather than a hex value, so the
   * class it resolves to carries a CSS variable and stays legible in light
   * and dark. `resolve` only carries it through; the class table lives on
   * the client, because Tailwind scans source text and a computed
   * `bg-${token}-400` compiles to nothing.
   */
  describe("colour", () => {
    it("carries the chosen token through", () => {
      const columns = config.resolve(
        project(["Doing", "Review"], { Doing: { color: "violet" } }),
        LABELS,
      );
      expect(columns.find((c) => c.name === "Doing")?.color).toBe("violet");
    });

    it("leaves a column with no colour undefined, not defaulted", () => {
      // Absent is what "the board derives one" means. Resolving it to a
      // token here would leave two encodings of the same state and make
      // "clear the colour" impossible to express.
      const columns = config.resolve(
        project(["Doing", "Review"], { Doing: { color: "violet" } }),
        LABELS,
      );
      expect(columns.find((c) => c.name === "Review")?.color).toBeUndefined();
      expect(columns.find((c) => c.name === "To do")?.color).toBeUndefined();
    });

    it("is independent of status and wipLimit", () => {
      // All three live in one entry, so setting one must not disturb the
      // others - which is what the board's `setColor` merge depends on.
      const columns = config.resolve(
        project(["Done-ish"], {
          "Done-ish": { status: "completed", wipLimit: 4, color: "green" },
        }),
        LABELS,
      );
      const column = columns.find((c) => c.name === "Done-ish");
      expect(column).toMatchObject({
        status: "completed",
        wipLimit: 4,
        color: "green",
        synthesized: false,
      });
    });

    it("is carried by settingsOf, so a rename can move it across", () => {
      // `renameKanbanColumn` reads the old entry and writes it under the new
      // name. Without the colour in it, renaming a column would silently
      // reset its tint.
      expect(
        config.settingsOf(
          { kanbanColumnConfig: { Doing: { color: "amber", wipLimit: 3 } } },
          "Doing",
        ),
      ).toEqual({ color: "amber", wipLimit: 3 });
    });
  });

  /**
   * #Q5103: the board's Landing lane, synthesized whatever the project
   * configured, before the first done column; never in the settings frame.
   */
  describe("the Landing lane", () => {
    const BOARD = { ...LABELS, landing: "Landing" };

    it("sits before Completed on the board, and nowhere without its label", () => {
      expect(
        config
          .resolve(project(["In Progress"]), BOARD)
          .map((c) => [c.name, c.status, c.synthesized]),
      ).toEqual([
        ["Draft", "draft", true],
        ["To do", "todo", true],
        ["In Progress", "in_progress", false],
        ["Landing", "landing", true],
        ["Completed", "completed", true],
      ]);
      expect(
        config
          .resolve(project(["In Progress"]), LABELS)
          .some((c) => c.status === "landing"),
      ).toBe(false);
    });

    it("sits before the first of the project's own done columns", () => {
      const columns = config.resolve(
        project(["Doing", "Shipped", "Archived"], {
          Shipped: { status: "completed" },
          Archived: { status: "completed" },
        }),
        BOARD,
      );
      expect(columns.map((c) => c.name)).toEqual([
        "Draft",
        "To do",
        "Doing",
        "Landing",
        "Shipped",
        "Archived",
      ]);
    });
  });
});
