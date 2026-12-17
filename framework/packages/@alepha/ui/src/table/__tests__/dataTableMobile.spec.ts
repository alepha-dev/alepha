import { describe, expect, it } from "vitest";

import { isEmptyCellNode, resolveMobileColumns } from "../dataTableMobile.ts";
import type { ColumnDef } from "../dataTableTypes.ts";

interface Row {
  id: number;
  status: string;
  title: string;
  progress: string;
  release?: string;
  reviews: number;
  updatedAt: string;
}

const col = (
  label: string,
  extra?: Partial<ColumnDef<Row>>,
): ColumnDef<Row> => ({
  label,
  cell: () => label,
  ...extra,
});

describe("resolveMobileColumns", () => {
  it("buckets columns by explicit mobile roles and drops hidden columns", () => {
    const columns: Array<[string, ColumnDef<Row>]> = [
      ["status", col("Status", { mobile: "badge" })],
      ["title", col("Epic", { mobile: "title" })],
      ["progress", col("Progress", { mobile: "body" })],
      ["release", col("Release", { mobile: "badge" })],
      ["reviews", col("Reviews", { mobile: "detail" })],
      ["updatedAt", col("Updated", { mobile: "meta" })],
      ["internal", col("Internal", { mobile: "hidden" })],
    ];

    const buckets = resolveMobileColumns(columns);
    expect(buckets.title.map(([k]) => k)).toEqual(["title"]);
    expect(buckets.badge.map(([k]) => k)).toEqual(["status", "release"]);
    expect(buckets.body.map(([k]) => k)).toEqual(["progress"]);
    expect(buckets.meta.map(([k]) => k)).toEqual(["updatedAt"]);
    expect(buckets.detail.map(([k]) => k)).toEqual(["reviews"]);
  });

  it("promotes the first non-hidden column to title when explicit roles omit title", () => {
    const columns: Array<[string, ColumnDef<Row>]> = [
      ["secret", col("Secret", { mobile: "hidden" })],
      ["name", col("Name")],
      ["status", col("Status", { mobile: "badge" })],
    ];

    const buckets = resolveMobileColumns(columns);
    expect(buckets.title.map(([k]) => k)).toEqual(["name"]);
    expect(buckets.badge.map(([k]) => k)).toEqual(["status"]);
    expect(buckets.detail).toEqual([]);
  });

  it("infers semantic roles automatically when no column declares mobile", () => {
    const columns: Array<[string, ColumnDef<Row>]> = [
      ["status", col("Status", { className: "w-32" })],
      ["title", col("Epic", { className: "w-full max-w-0 min-w-48" })],
      ["release", col("Release")],
      ["reviews", col("Reviews")],
      ["updatedAt", col("Updated")],
    ];

    const buckets = resolveMobileColumns(columns);
    expect(buckets.title.map(([k]) => k)).toEqual(["title"]);
    expect(buckets.badge.map(([k]) => k)).toEqual(["status", "release"]);
    expect(buckets.meta.map(([k]) => k)).toEqual(["updatedAt"]);
    expect(buckets.detail.map(([k]) => k)).toEqual(["reviews"]);
  });

  it("falls back to the first column as title when no column carries w-full/max-w-0", () => {
    const columns: Array<[string, ColumnDef<Row>]> = [
      ["model", col("Model")],
      ["input", col("Input /M")],
      ["output", col("Output /M")],
    ];

    const buckets = resolveMobileColumns(columns);
    expect(buckets.title.map(([k]) => k)).toEqual(["model"]);
    expect(buckets.detail.map(([k]) => k)).toEqual(["input", "output"]);
  });
});

describe("isEmptyCellNode", () => {
  it("treats null, undefined, booleans, blank strings and dashes as empty", () => {
    expect(isEmptyCellNode(null)).toBe(true);
    expect(isEmptyCellNode(undefined)).toBe(true);
    expect(isEmptyCellNode(false)).toBe(true);
    expect(isEmptyCellNode("")).toBe(true);
    expect(isEmptyCellNode("   ")).toBe(true);
    expect(isEmptyCellNode("-")).toBe(true);
    expect(isEmptyCellNode("–")).toBe(true);
    expect(isEmptyCellNode("—")).toBe(true);
  });

  it("keeps meaningful text and numbers", () => {
    expect(isEmptyCellNode("1.3.0")).toBe(false);
    expect(isEmptyCellNode(0)).toBe(false);
    expect(isEmptyCellNode(2)).toBe(false);
  });
});
