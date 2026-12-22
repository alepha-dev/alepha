import type { FolioGraph as FolioGraphData } from "../../../../../../api/schemas/folioGraphSchema.ts";
import type { FolioTreeEntry } from "../../../../../../api/schemas/folioTreeEntrySchema.ts";
import {
  directoryTrail,
  type FolioPathDirectory,
} from "../header/folioPath.ts";

/**
 * How a folio is drawn: a text is a dot, a table or a calendar a square, a
 * file an empty square.
 */
export type FolioGraphShape = "dot" | "square" | "file";

export interface FolioGraphNode {
  id: string;
  shortId: number;
  title: string;
  shape: FolioGraphShape;
  /**
   * The top directory it is under, an index in `groups`; -1 at the root.
   */
  group: number;
}

export interface FolioGraphModel {
  nodes: FolioGraphNode[];
  edges: Array<[number, number]>;
  degree: number[];
  /**
   * The top directories' names, in the order that gives each its colour.
   */
  groups: string[];
}

/**
 * How many folios the graph around one folio shows at most.
 */
const AROUND_LIMIT = 24;

/**
 * The project's folios and links as the graph draws them. With `around`,
 * only that folio and the ones a link away from it.
 */
export const buildFolioGraph = (input: {
  data: FolioGraphData;
  folios: Pick<FolioTreeEntry, "id" | "type" | "directoryId">[];
  directories: FolioPathDirectory[];
  around?: string;
}): FolioGraphModel => {
  const kept = input.around ? idsAround(input.data, input.around) : undefined;
  const source = input.data.nodes.filter((node) => !kept || kept.has(node.id));

  const tops = input.directories
    .filter((d) => !d.parentId)
    .sort((a, b) => a.name.localeCompare(b.name));
  const groupOf = new Map(tops.map((d, index) => [d.id, index]));
  const folioOf = new Map(input.folios.map((folio) => [folio.id, folio]));

  const nodes = source.map((node): FolioGraphNode => {
    const folio = folioOf.get(node.id);
    const top = directoryTrail(input.directories, folio?.directoryId)[0];
    return {
      id: node.id,
      shortId: node.shortId,
      title: node.title,
      shape:
        folio?.type === "file"
          ? "file"
          : folio?.type === "table" || folio?.type === "calendar"
            ? "square"
            : "dot",
      group: top ? (groupOf.get(top.id) ?? -1) : -1,
    };
  });

  const indexOf = new Map(nodes.map((node, index) => [node.id, index]));
  const edges: Array<[number, number]> = [];
  const degree = nodes.map(() => 0);
  for (const edge of input.data.edges) {
    const a = indexOf.get(edge.from);
    const b = indexOf.get(edge.to);
    if (a === undefined || b === undefined) continue;
    edges.push([a, b]);
    degree[a]++;
    degree[b]++;
  }
  return { nodes, edges, degree, groups: tops.map((d) => d.name) };
};

const idsAround = (data: FolioGraphData, id: string): Set<string> => {
  const kept = new Set([id]);
  for (const edge of data.edges) {
    if (kept.size > AROUND_LIMIT) break;
    if (edge.from === id) kept.add(edge.to);
    if (edge.to === id) kept.add(edge.from);
  }
  return kept;
};

/**
 * A directory's colour: the theme's folio colour turned around the wheel,
 * by the golden angle so that neighbours in the list are far apart.
 */
export const folioGraphColor = (group: number): string | undefined =>
  group < 0
    ? undefined
    : `oklch(from var(--folio-tree-folio) l max(c, 0.13) calc(h + ${Math.round((group * 137.5) % 360)}))`;
