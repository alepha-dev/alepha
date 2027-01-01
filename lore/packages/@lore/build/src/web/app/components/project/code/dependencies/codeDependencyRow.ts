import type { CodeDependencies } from "../../../../../../api/schemas/codeDependenciesSchema.ts";
import type { CodeDependencyResource } from "../../../../../../api/schemas/codeDependencySchema.ts";
import type { CodeVendoredSource } from "../../../../../../api/schemas/codeVendoredSourceSchema.ts";
import {
  type CodeDependencyKind,
  codeDependencyKey,
  codeDependencyKinds,
  isDependencyBehind,
} from "./codeDependencyList.ts";
import { codeVendoredName, isVendoredBehind } from "./codeVendoredSource.ts";

/**
 * One line of the list: a package of the lockfile, or the source the
 * repository vendors (#Q6829).
 */
export type CodeDependencyRow =
  | {
      key: string;
      name: string;
      dependency: CodeDependencyResource;
      vendored?: undefined;
    }
  | {
      key: string;
      name: string;
      dependency?: undefined;
      vendored: CodeVendoredSource;
    };

/**
 * No package is called this.
 */
export const CODE_VENDORED_KEY = ".vendor";

export const codeDependencyRows = (
  dependencies: CodeDependencies,
): CodeDependencyRow[] => [
  ...(dependencies.vendored
    ? [
        {
          key: CODE_VENDORED_KEY,
          name: codeVendoredName(dependencies.vendored),
          vendored: dependencies.vendored,
        },
      ]
    : []),
  ...dependencies.packages.map((dependency) => ({
    key: codeDependencyKey(dependency),
    name: dependency.name,
    dependency,
  })),
];

export const isRowBehind = (it: CodeDependencyRow): boolean =>
  it.vendored
    ? isVendoredBehind(it.vendored)
    : isDependencyBehind(it.dependency);

export const codeDependencyRowKinds = (
  it: CodeDependencyRow,
): CodeDependencyKind[] =>
  it.vendored ? [it.vendored.update] : codeDependencyKinds(it.dependency);

/**
 * The packages and the vendored source among some lines.
 */
export const codeDependencyPicked = (
  rows: CodeDependencyRow[],
): { packages: CodeDependencyResource[]; vendored?: CodeVendoredSource } => ({
  packages: rows.flatMap((it) => (it.dependency ? [it.dependency] : [])),
  vendored: rows.find((it) => it.vendored)?.vendored,
});
